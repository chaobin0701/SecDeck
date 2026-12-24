import { createHash } from 'node:crypto';
import { z } from 'zod';
import { agentConfigSchema, resourceInputSchema, skillConfigSchema } from '@sentinelforge/contracts';
import type { Database } from '@sentinelforge/database';
import { auditLogs, resources, settings } from '@sentinelforge/database/schema';
import { mainAgentLock, readMainAgent } from './agents.js';

const itemSchema = z.object({
  name: z.string().trim().min(1).max(100),
  title: z.string().min(1),
  summary: z.string(),
  body: z.string().min(1),
  enabled: z.boolean(),
});
const seedSchema = z.object({
  exportedAt: z.string(),
  playbooks: z.array(itemSchema.extend({ tags: z.string() })),
  roles: z.array(itemSchema.extend({ kind: z.enum(['core', 'custom']) })),
});

export interface LiteSource {
  repository: string;
  commit: string;
  seedSha256: string;
}

export function prepareLiteResources(input: unknown, source: LiteSource) {
  const seed = seedSchema.parse(input);
  const skillNames = new Set(seed.playbooks.map((item) => item.name));
  const entries = [
    ...seed.playbooks.map((item) => ({ kind: 'skills' as const, item })),
    ...seed.roles.map((item) => ({ kind: 'agents' as const, item })),
  ].map(({ kind, item }) => {
    const instructions = `${item.summary}\n\n${item.body}`;
    const config = kind === 'skills'
      ? skillConfigSchema.parse({ description: item.summary.slice(0, 1024), instructions })
      : agentConfigSchema.parse({ instructions });
    const record = {
      id: `sfl-${kind === 'skills' ? 'skill' : 'agent'}-${item.name}`,
      kind,
      ...resourceInputSchema.parse({
        name: kind === 'skills' ? item.name : item.title,
        enabled: item.enabled,
        config,
      }),
    };
    const linkedSkills = [...item.body.matchAll(/\.\.\/([^/)]+)\/SKILL\.md/g)]
      .map((match) => match[1]);
    return {
      record,
      sourceName: item.name,
      title: item.title,
      summary: item.summary,
      bodySha256: createHash('sha256').update(item.body).digest('hex'),
      missingSkills: [...new Set(linkedSkills.filter((name) => !skillNames.has(name)))].sort(),
    };
  });
  const names = entries.map(({ record }) => `${record.kind}/${record.name}`);
  const ids = entries.map(({ record }) => record.id);
  if (new Set(names).size !== names.length || new Set(ids).size !== ids.length)
    throw new Error('Source contains duplicate resource names or IDs');
  return { source, exportedAt: seed.exportedAt, entries };
}

export async function importLiteResources(
  db: Database,
  prepared: ReturnType<typeof prepareLiteResources>,
) {
  return db.transaction(async (transaction) => {
    await transaction.execute(mainAgentLock);
    const main = await readMainAgent(transaction);
    const created: string[] = [];
    const skipped: string[] = [];
    for (const { record } of prepared.entries) {
      // INSERT-only also protects resources edited through the UI between imports.
      const inserted = await transaction.insert(resources).values(record)
        .onConflictDoNothing().returning({ id: resources.id });
      if (inserted.length) created.push(record.id);
      else skipped.push(record.id);
    }
    const result = {
      source: prepared.source,
      exportedAt: prepared.exportedAt,
      mainAgentId: main.id,
      created,
      skipped,
      entries: prepared.entries.map(({ record, ...provenance }) => ({
        id: record.id, kind: record.kind, name: record.name, enabled: record.enabled, ...provenance,
      })),
    };
    if (created.length) {
      const importId = `resource-import:lite:${crypto.randomUUID()}`;
      await transaction.insert(settings).values({ id: importId, value: result });
      await transaction.insert(auditLogs).values({
        id: crypto.randomUUID(),
        action: 'resources.import',
        resourceId: importId,
        sourceIp: 'local-cli',
        metadata: { source: prepared.source, created: created.length, skipped: skipped.length },
      });
    }
    return result;
  });
}
