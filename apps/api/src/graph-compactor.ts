import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import { factEdges, projectFacts, projects } from '@sentinelforge/database/schema';

export interface CompactionNode {
  id: string;
  factKey: string;
  nodeKind: string;
  explorationState: string;
  summary: string;
  coldSinceRound: number | null;
  contentVersion: number;
}

export interface CompactionEdge {
  sourceFactKey: string;
  targetFactKey: string;
  edgeType: string;
}

const NEVER_FOLD_KINDS = new Set(['finding', 'goal', 'hint', 'begin', 'digest']);

export function isLiveIntentNode(node: CompactionNode): boolean {
  return (
    node.nodeKind === 'intent' &&
    ['unexplored', 'testing', 'blocked'].includes(node.explorationState)
  );
}

/**
 * Pure graph hot-set calculation (adapted from ARTEX coldgraph.go):
 * A node is HOT iff:
 * 1) It is a live intent, OR
 * 2) It can reach a live intent going downstream (ancestor of any live intent), OR
 * 3) It is a direct child of a live intent (freshly produced facts).
 */
export function computeHotNodeKeys(
  nodes: CompactionNode[],
  edges: CompactionEdge[],
): Set<string> {
  const byKey = new Map(nodes.map((n) => [n.factKey, n]));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();

  for (const e of edges) {
    if (e.edgeType === 'covers') continue;
    if (!byKey.has(e.sourceFactKey) || !byKey.has(e.targetFactKey)) continue;
    const p = parents.get(e.targetFactKey) ?? [];
    p.push(e.sourceFactKey);
    parents.set(e.targetFactKey, p);

    const c = children.get(e.sourceFactKey) ?? [];
    c.push(e.targetFactKey);
    children.set(e.sourceFactKey, c);
  }

  const hot = new Set<string>();
  const stack: string[] = [];

  for (const n of nodes) {
    if (isLiveIntentNode(n)) stack.push(n.factKey);
  }

  // Walk upstream from every live intent, marking all ancestors hot
  while (stack.length > 0) {
    const key = stack.pop()!;
    if (hot.has(key)) continue;
    hot.add(key);
    for (const parentKey of parents.get(key) ?? []) {
      if (!hot.has(parentKey)) stack.push(parentKey);
    }
  }

  // Direct children of live intents stay hot
  for (const n of nodes) {
    if (isLiveIntentNode(n)) {
      for (const childKey of children.get(n.factKey) ?? []) {
        hot.add(childKey);
      }
    }
  }

  return hot;
}

export function computeStructuralColdKeys(
  nodes: CompactionNode[],
  edges: CompactionEdge[],
): Set<string> {
  const hot = computeHotNodeKeys(nodes, edges);
  const cold = new Set<string>();
  for (const n of nodes) {
    if (NEVER_FOLD_KINDS.has(n.nodeKind)) continue;
    if (!hot.has(n.factKey)) cold.add(n.factKey);
  }
  return cold;
}

export function groupConnectedColdBlocks(
  coldKeys: Set<string>,
  edges: CompactionEdge[],
  minBlockSize = 2,
): string[][] {
  const adj = new Map<string, Set<string>>();
  for (const key of coldKeys) adj.set(key, new Set());

  for (const e of edges) {
    if (e.edgeType === 'covers') continue;
    if (coldKeys.has(e.sourceFactKey) && coldKeys.has(e.targetFactKey)) {
      adj.get(e.sourceFactKey)!.add(e.targetFactKey);
      adj.get(e.targetFactKey)!.add(e.sourceFactKey);
    }
  }

  const visited = new Set<string>();
  const blocks: string[][] = [];

  for (const key of coldKeys) {
    if (visited.has(key)) continue;
    const comp: string[] = [];
    const queue = [key];
    visited.add(key);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const next of adj.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (comp.length >= minBlockSize) {
      blocks.push(comp.sort());
    }
  }

  return blocks;
}

export async function runProjectGraphCompaction(
  db: Database,
  projectId: string,
  options?: { minColdRounds?: number; minBlockSize?: number },
) {
  const minColdRounds = options?.minColdRounds ?? 3;
  const minBlockSize = options?.minBlockSize ?? 2;

  return db.transaction(async (transaction) => {
    await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${projectId}))`);
    const [project] = await transaction.select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new Error('项目不存在');
    const nextRound = (project.explorationRound ?? 0) + 1;

    await transaction
      .update(projects)
      .set({ explorationRound: nextRound, updatedAt: new Date() })
      .where(eq(projects.id, projectId));

    const [factRows, edgeRows] = await Promise.all([
      transaction
        .select()
        .from(projectFacts)
        .where(and(eq(projectFacts.project_id, projectId), eq(projectFacts.status, 'active'))).for('update'),
      transaction.select().from(factEdges).where(eq(factEdges.project_id, projectId)),
    ]);

    const nodes: CompactionNode[] = factRows.map((r) => ({
      id: r.id,
      factKey: r.fact_key,
      nodeKind: r.node_kind,
      explorationState: r.exploration_state,
      summary: r.summary,
      coldSinceRound: r.cold_since_round ?? null,
      contentVersion: r.content_version ?? 0,
    }));
    const edges: CompactionEdge[] = edgeRows.map((e) => ({
      sourceFactKey: e.source_fact_key,
      targetFactKey: e.target_fact_key,
      edgeType: e.edge_type,
    }));

    const coveredKeys = new Set(
      edges.filter((e) => e.edgeType === 'covers').map((e) => e.targetFactKey),
    );
    const structuralCold = computeStructuralColdKeys(nodes, edges);

    // Stamp cold_since_round on newly cold nodes; clear on revived hot nodes
    for (const n of nodes) {
      if (structuralCold.has(n.factKey)) {
        if (n.coldSinceRound === null) {
          n.coldSinceRound = nextRound;
          await transaction
            .update(projectFacts)
            .set({ cold_since_round: nextRound })
            .where(eq(projectFacts.id, n.id));
        }
      } else if (n.coldSinceRound !== null) {
        n.coldSinceRound = null;
        await transaction
          .update(projectFacts)
          .set({ cold_since_round: null })
          .where(eq(projectFacts.id, n.id));
      }
    }

    const eligibleCold = new Set<string>();
    for (const n of nodes) {
      if (
        structuralCold.has(n.factKey) &&
        !coveredKeys.has(n.factKey) &&
        n.coldSinceRound !== null &&
        nextRound - n.coldSinceRound >= minColdRounds
      ) {
        eligibleCold.add(n.factKey);
      }
    }

    const blocks = groupConnectedColdBlocks(eligibleCold, edges, minBlockSize);
    const byKey = new Map(nodes.map((n) => [n.factKey, n]));
    const digestIds: string[] = [];

    for (const block of blocks) {
      const members = block.map((k) => byKey.get(k)!).filter(Boolean);
      if (members.length < minBlockSize) continue;

      const digestId = randomUUID();
      const digestKey = `digest:r${nextRound}:${digestId.slice(0, 8)}`;
      const summaryText = `已归档 ${members.length} 个冷探索节点：${members
        .slice(0, 3)
        .map((m) => m.summary.slice(0, 40))
        .join('；')}${members.length > 3 ? '…' : ''}`;
      const bodyText = members
        .map((m) => `- [${m.nodeKind}/${m.explorationState}] ${m.factKey}: ${m.summary}`)
        .join('\n');

      await transaction.insert(projectFacts).values({
        id: digestId,
        project_id: projectId,
        fact_key: digestKey,
        category: 'note',
        summary: summaryText,
        body: bodyText,
        confidence: 'confirmed',
        status: 'active',
        graph_layer: 'exploration',
        node_kind: 'digest',
        exploration_state: 'confirmed',
        attributes: { coveredCount: members.length, round: nextRound },
        pinned: false,
      });

      await transaction.insert(factEdges).values(
        members.map((m) => ({
          id: randomUUID(),
          project_id: projectId,
          source_fact_key: digestKey,
          target_fact_key: m.factKey,
          edge_type: 'covers',
          description: `第 ${nextRound} 轮冷节点自动折叠`,
        })),
      );
      digestIds.push(digestId);
    }

    return {
      projectId,
      round: nextRound,
      coldNodeCount: structuralCold.size,
      eligibleCount: eligibleCold.size,
      foldedBlocks: digestIds.length,
      digestIds,
    };
  });
}
