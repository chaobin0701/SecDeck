import { desc, eq } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import {
  factEdges,
  findings,
  projectFacts,
  projectFiles,
  type ReportSourceBaseline,
  type ReportWordSnapshot,
} from '@sentinelforge/database/schema';

export interface ReportSyncDiff {
  hasUpdates: boolean;
  totalChanges: number;
  baselineCapturedAt: string | null;
  addedFindings: Array<{ id: string; title: string; severity: string; status: string }>;
  updatedFindings: Array<{
    id: string;
    title: string;
    severity: string;
    status: string;
    prevStatus?: string;
    prevSeverity?: string;
  }>;
  removedFindingsCount: number;
  addedFacts: Array<{ factKey: string; nodeKind: string; state: string; summary: string }>;
  updatedFacts: Array<{
    factKey: string;
    nodeKind: string;
    state: string;
    prevState?: string;
    summary: string;
  }>;
  edgesDelta: number;
  addedImages: Array<{ id: string; filename: string; note: string; previewUrl: string }>;
}

function isImageFile(f: { contentType: string; filename: string }): boolean {
  return (
    f.contentType.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp)$/i.test(f.filename)
  );
}

/**
 * Captures a compact fingerprint of the project's findings, exploration graph nodes/edges,
 * and image assets at the moment a report version is written.
 */
export async function captureReportSourceBaseline(
  db: Pick<Database, 'select'>,
  projectId: string,
): Promise<ReportSourceBaseline> {
  const [findingRows, factRows, edgeRows, fileRows] = await Promise.all([
    db
      .select({
        id: findings.id,
        title: findings.title,
        severity: findings.severity,
        status: findings.status,
        updatedAt: findings.updated_at,
      })
      .from(findings)
      .where(eq(findings.project_id, projectId)),
    db
      .select({
        factKey: projectFacts.fact_key,
        nodeKind: projectFacts.node_kind,
        state: projectFacts.exploration_state,
        summary: projectFacts.summary,
        updatedAt: projectFacts.updated_at,
      })
      .from(projectFacts)
      .where(eq(projectFacts.project_id, projectId))
      .orderBy(desc(projectFacts.updated_at))
      .limit(300),
    db
      .select({ id: factEdges.id })
      .from(factEdges)
      .where(eq(factEdges.project_id, projectId)),
    db
      .select({
        id: projectFiles.id,
        filename: projectFiles.filename,
        contentType: projectFiles.contentType,
      })
      .from(projectFiles)
      .where(eq(projectFiles.projectId, projectId)),
  ]);

  const findingsMap: ReportSourceBaseline['findings'] = {};
  for (const f of findingRows) {
    findingsMap[f.id] = {
      title: f.title.slice(0, 160),
      severity: f.severity,
      status: f.status,
      updatedAt: f.updatedAt.toISOString(),
    };
  }

  const factsMap: ReportSourceBaseline['facts'] = {};
  for (const fact of factRows) {
    factsMap[fact.factKey] = {
      nodeKind: fact.nodeKind,
      state: fact.state,
      summary: fact.summary.slice(0, 160),
      updatedAt: fact.updatedAt.toISOString(),
    };
  }

  const imageIds = fileRows.filter(isImageFile).map((f) => f.id);

  return {
    capturedAt: new Date().toISOString(),
    findings: findingsMap,
    facts: factsMap,
    edgesCount: edgeRows.length,
    imageIds,
  };
}

/**
 * Computes exact project changes (findings, exploration graph, images) since a report's latest version.
 * Falls back gracefully to timestamp comparison for older versions created before sourceBaseline existed.
 */
export async function computeReportSyncDiff(
  db: Pick<Database, 'select'>,
  projectId: string,
  latestVersion: { createdAt: Date; wordSnapshot: ReportWordSnapshot | null } | null,
): Promise<ReportSyncDiff> {
  const empty: ReportSyncDiff = {
    hasUpdates: false,
    totalChanges: 0,
    baselineCapturedAt: null,
    addedFindings: [],
    updatedFindings: [],
    removedFindingsCount: 0,
    addedFacts: [],
    updatedFacts: [],
    edgesDelta: 0,
    addedImages: [],
  };
  if (!latestVersion) return empty;

  const baseline = latestVersion.wordSnapshot?.sourceBaseline ?? null;
  const fallbackCutoffMs = latestVersion.createdAt.getTime();
  const baselineCapturedAt = baseline?.capturedAt ?? latestVersion.createdAt.toISOString();

  const [findingRows, factRows, edgeRows, fileRows] = await Promise.all([
    db
      .select({
        id: findings.id,
        title: findings.title,
        severity: findings.severity,
        status: findings.status,
        createdAt: findings.created_at,
        updatedAt: findings.updated_at,
      })
      .from(findings)
      .where(eq(findings.project_id, projectId))
      .orderBy(desc(findings.updated_at)),
    db
      .select({
        factKey: projectFacts.fact_key,
        nodeKind: projectFacts.node_kind,
        state: projectFacts.exploration_state,
        summary: projectFacts.summary,
        createdAt: projectFacts.created_at,
        updatedAt: projectFacts.updated_at,
      })
      .from(projectFacts)
      .where(eq(projectFacts.project_id, projectId))
      .orderBy(desc(projectFacts.updated_at))
      .limit(300),
    db
      .select({ id: factEdges.id, createdAt: factEdges.created_at })
      .from(factEdges)
      .where(eq(factEdges.project_id, projectId)),
    db
      .select({
        id: projectFiles.id,
        filename: projectFiles.filename,
        contentType: projectFiles.contentType,
        note: projectFiles.note,
        createdAt: projectFiles.createdAt,
      })
      .from(projectFiles)
      .where(eq(projectFiles.projectId, projectId))
      .orderBy(desc(projectFiles.createdAt)),
  ]);

  const addedFindings: ReportSyncDiff['addedFindings'] = [];
  const updatedFindings: ReportSyncDiff['updatedFindings'] = [];
  let removedFindingsCount = 0;

  if (baseline) {
    const liveIds = new Set(findingRows.map((f) => f.id));
    for (const oldId of Object.keys(baseline.findings)) {
      if (!liveIds.has(oldId)) removedFindingsCount += 1;
    }
    for (const f of findingRows) {
      const prev = baseline.findings[f.id];
      if (!prev) {
        addedFindings.push({ id: f.id, title: f.title, severity: f.severity, status: f.status });
      } else if (
        prev.status !== f.status ||
        prev.severity !== f.severity ||
        new Date(f.updatedAt).getTime() > new Date(prev.updatedAt).getTime() + 1000
      ) {
        updatedFindings.push({
          id: f.id,
          title: f.title,
          severity: f.severity,
          status: f.status,
          ...(prev.status !== f.status ? { prevStatus: prev.status } : {}),
          ...(prev.severity !== f.severity ? { prevSeverity: prev.severity } : {}),
        });
      }
    }
  } else {
    for (const f of findingRows) {
      if (f.createdAt.getTime() > fallbackCutoffMs + 1000) {
        addedFindings.push({ id: f.id, title: f.title, severity: f.severity, status: f.status });
      } else if (f.updatedAt.getTime() > fallbackCutoffMs + 1000) {
        updatedFindings.push({ id: f.id, title: f.title, severity: f.severity, status: f.status });
      }
    }
  }

  const addedFacts: ReportSyncDiff['addedFacts'] = [];
  const updatedFacts: ReportSyncDiff['updatedFacts'] = [];

  if (baseline) {
    for (const fact of factRows) {
      const prev = baseline.facts[fact.factKey];
      if (!prev) {
        addedFacts.push({
          factKey: fact.factKey,
          nodeKind: fact.nodeKind,
          state: fact.state,
          summary: fact.summary,
        });
      } else if (
        prev.state !== fact.state ||
        prev.summary !== fact.summary.slice(0, 160) ||
        new Date(fact.updatedAt).getTime() > new Date(prev.updatedAt).getTime() + 1000
      ) {
        updatedFacts.push({
          factKey: fact.factKey,
          nodeKind: fact.nodeKind,
          state: fact.state,
          ...(prev.state !== fact.state ? { prevState: prev.state } : {}),
          summary: fact.summary,
        });
      }
    }
  } else {
    for (const fact of factRows) {
      if (fact.createdAt.getTime() > fallbackCutoffMs + 1000) {
        addedFacts.push({
          factKey: fact.factKey,
          nodeKind: fact.nodeKind,
          state: fact.state,
          summary: fact.summary,
        });
      } else if (fact.updatedAt.getTime() > fallbackCutoffMs + 1000) {
        updatedFacts.push({
          factKey: fact.factKey,
          nodeKind: fact.nodeKind,
          state: fact.state,
          summary: fact.summary,
        });
      }
    }
  }

  const edgesDelta = baseline
    ? Math.max(0, edgeRows.length - baseline.edgesCount)
    : edgeRows.filter((e) => e.createdAt.getTime() > fallbackCutoffMs + 1000).length;

  const baselineImageSet = baseline ? new Set(baseline.imageIds) : null;
  const addedImages = fileRows
    .filter(isImageFile)
    .filter((f) =>
      baselineImageSet
        ? !baselineImageSet.has(f.id)
        : f.createdAt.getTime() > fallbackCutoffMs + 1000,
    )
    .slice(0, 20)
    .map((f) => ({
      id: f.id,
      filename: f.filename,
      note: f.note || '',
      previewUrl: `/api/v1/projects/${projectId}/files/${f.id}/preview`,
    }));

  const totalChanges =
    addedFindings.length +
    updatedFindings.length +
    removedFindingsCount +
    addedFacts.length +
    updatedFacts.length +
    edgesDelta +
    addedImages.length;

  return {
    hasUpdates: totalChanges > 0,
    totalChanges,
    baselineCapturedAt,
    addedFindings: addedFindings.slice(0, 25),
    updatedFindings: updatedFindings.slice(0, 25),
    removedFindingsCount,
    addedFacts: addedFacts.slice(0, 25),
    updatedFacts: updatedFacts.slice(0, 25),
    edgesDelta,
    addedImages,
  };
}
