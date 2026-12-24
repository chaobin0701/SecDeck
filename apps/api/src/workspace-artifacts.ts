import { createHash } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { artifacts, auditLogs, commands, conversations, findings, projectFacts, runEvents, runs } from "@sentinelforge/database/schema";
import {
  copyWorkspaceOutputToStorage,
  outputInventory,
  sessionWorkspace,
  type WorkspaceOutput,
} from "@sentinelforge/shared/workspaces";
import type { Services } from "./context.js";
import { ArtifactStorage } from "./storage.js";

export async function outputBaseline(services: Services, sessionId: string) {
  const directory = await sessionWorkspace(
    services.config.dataDirectory,
    sessionId,
  );
  return outputInventory(directory);
}

export async function archiveOutputs(
  services: Services,
  run: typeof runs.$inferSelect,
) {
  if (!Array.isArray(run.snapshot.outputBaseline)) return;
  const directory = await sessionWorkspace(
    services.config.dataDirectory,
    run.conversationId,
  );
  const baseline = (run.snapshot.outputBaseline ?? []) as WorkspaceOutput[];
  const storage = new ArtifactStorage(services);
  const failures: string[] = [];
  let inventory: WorkspaceOutput[];
  try {
    const [current] = await services.db.select().from(runs).where(eq(runs.id, run.id));
    const savedInventory = current?.snapshot.outputArchiveInventory;
    inventory = Array.isArray(savedInventory)
      ? savedInventory as WorkspaceOutput[]
      : await outputInventory(directory);
    if (!Array.isArray(savedInventory)) {
      await services.db.update(runs).set({
        snapshot: { ...(current?.snapshot ?? run.snapshot), outputArchiveInventory: inventory },
      }).where(eq(runs.id, run.id));
    }
  } catch (error) {
    await services.db
      .insert(runEvents)
      .values({
        eventId: `${run.id}:outputs:scan-error`,
        runId: run.id,
        conversationId: run.conversationId,
        type: "artifacts.error",
        data: { errors: ["无法读取产物目录，请检查目录状态"] },
      })
      .onConflictDoNothing();
    throw error;
  }
  for (const file of inventory) {
    if (
      baseline.some(
        (previous) =>
          previous.relative === file.relative &&
          previous.sha256 === file.sha256,
      )
    )
      continue;
    try {
      const id = createHash("sha256")
        .update(`${run.id}:${file.relative}:${file.sha256}`)
        .digest("hex");
      if (
        (
          await services.db
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(eq(artifacts.id, id))
        ).length
      )
        continue;
      await mkdir(path.join(services.config.dataDirectory, "artifacts"), {
        recursive: true,
      });
      const targetPath = storage.localPath(id);
      const copied = await copyWorkspaceOutputToStorage(
        directory,
        file.relative,
        targetPath,
      );
      if (copied.sha256 !== file.sha256) {
        await unlink(targetPath).catch(() => undefined);
        throw new Error("产物在归档后已变化，无法作为原任务证据保存");
      }
      await services.db
        .insert(artifacts)
        .values({
          id,
          conversationId: run.conversationId,
          filename: file.relative,
          contentType: copied.contentType,
          size: copied.size,
          sha256: copied.sha256,
          storageKey: id,
          runId: run.id,
          createdBy: run.createdBy,
        })
        .onConflictDoNothing();
    } catch (error) {
      failures.push(
        `${file.relative}: ${error instanceof Error ? error.message : "归档失败"}`,
      );
    }
  }
  await services.db
    .insert(runEvents)
    .values({
      eventId: `${run.id}:outputs:${failures.length ? "retry" : "complete"}`,
      runId: run.id,
      conversationId: run.conversationId,
      type: failures.length ? "artifacts.error" : "artifacts.updated",
      data: { errors: failures },
    })
    .onConflictDoNothing();
  if (failures.length) throw new Error(failures.join("\n"));
}

export async function verifyRunOutputs(services: Services, run: typeof runs.$inferSelect) {
  const { db } = services;
  const eventId = `${run.id}:verification`;
  const [previous] = await db.select().from(runEvents).where(eq(runEvents.eventId, eventId));
  if (previous) return previous.data;

  await archiveOutputs(services, run);
  const files = await db.select().from(artifacts).where(eq(artifacts.runId, run.id));
  const storage = new ArtifactStorage(services);
  const issues: string[] = [];
  for (const file of files) {
    try {
      const bytes = await storage.bytes(file.storageKey);
      if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
        issues.push(`证据校验失败：${file.filename}`);
        continue;
      }
      if (/(?:^|\/)report\.(json|md)$/i.test(file.filename)) {
        const report = bytes.toString("utf8").trim();
        if (!report) throw new Error("Empty report");
        if (file.filename.toLowerCase().endsWith(".json")) {
          const parsed: unknown = JSON.parse(report);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid report");
        }
      }
    } catch {
      issues.push(`无法读取证据或报告格式无效：${file.filename}`);
    }
  }

  const [conversation] = await db.select({ projectId: conversations.projectId }).from(conversations)
    .where(eq(conversations.id, run.conversationId));
  const savedFindings = await db.select({ id: findings.id }).from(findings).where(eq(findings.run_id, run.id));
  const linkedFacts = conversation?.projectId
    ? await db.select({ key: projectFacts.fact_key, findingId: projectFacts.related_vulnerability_id })
        .from(projectFacts).where(and(eq(projectFacts.project_id, conversation.projectId),
          eq(projectFacts.source_conversation_id, run.conversationId),
          eq(projectFacts.status, "active"), isNotNull(projectFacts.related_vulnerability_id)))
    : [];
  if (linkedFacts.length && conversation?.projectId) {
    const ids = [...new Set(linkedFacts.map((fact) => fact.findingId!))];
    const linked = await db.select({ id: findings.id }).from(findings)
      .where(and(eq(findings.project_id, conversation.projectId), inArray(findings.id, ids)));
    const valid = new Set(linked.map((finding) => finding.id));
    for (const fact of linkedFacts)
      if (!valid.has(fact.findingId!)) issues.push(`事实关联记录不可用：${fact.key}`);
  }
  const data = { status: issues.length ? "failed" : "passed", artifacts: files.length,
    findings: savedFindings.length, linkedFacts: linkedFacts.length, issues: issues.slice(0, 50) };
  await db.transaction(async (tx) => {
    await tx.insert(runEvents).values({ eventId, runId: run.id, conversationId: run.conversationId,
      type: "run.verification", data }).onConflictDoNothing();
    await tx.insert(auditLogs).values({ id: eventId, actorId: run.createdBy, action: "run.verify",
      resourceId: run.id, sourceIp: "runtime", metadata: data }).onConflictDoNothing();
    await tx.update(commands).set({ status: "done" }).where(eq(commands.id, `${run.id}:archive`));
  });
  return data;
}
