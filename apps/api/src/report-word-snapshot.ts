import { eq } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import { projects, reportTemplates, type ReportWordSnapshot } from '@sentinelforge/database/schema';
import { captureReportSourceBaseline } from './report-sync.js';

export async function captureWordSnapshot(
  db: Pick<Database, 'select'>,
  report: { projectId: string; title: string; templateId: string | null },
  version: { versionNumber: number; createdAt: Date },
): Promise<ReportWordSnapshot> {
  const [[template], [project], sourceBaseline] = await Promise.all([
    report.templateId
      ? db.select().from(reportTemplates).where(eq(reportTemplates.id, report.templateId)).for('share')
      : Promise.resolve([]),
    db.select({ name: projects.name }).from(projects).where(eq(projects.id, report.projectId)),
    captureReportSourceBaseline(db, report.projectId).catch(() => undefined),
  ]);
  return {
    storageKey: template?.wordLayout ? template.storageKey : null,
    layout: template?.wordLayout ?? null,
    exportRules: template?.exportRules ?? null,
    revision: template?.updatedAt.toISOString() ?? null,
    ...(sourceBaseline ? { sourceBaseline } : {}),
    values: {
      projectName: project?.name ?? '',
      reportTitle: report.title,
      reportDate: version.createdAt.toISOString().slice(0, 10),
      reportVersion: `V${version.versionNumber}`,
    },
  };
}
