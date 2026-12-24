import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  auditLogs,
  conversations,
  projectReports,
  projects,
  reportTemplateReviews,
  reportTemplates,
  reportVersions,
  runs,
  sideQuestionRequests,
} from '@sentinelforge/database/schema';
import {
  idParamsSchema,
  projectReportCreateSchema,
  projectReportPatchSchema,
  reportManualVersionSchema,
  reportTemplatePatchSchema,
  reportTemplateReviewCreateSchema,
  reportTemplateReviewPatchSchema,
  reportWordLayoutEditSchema,
  reportExportRequestSchema,
} from '@sentinelforge/contracts';
import { sanitizeUploadFilename } from '@sentinelforge/shared/workspaces';
import { HttpError, requirePermission, type Services } from '../context.js';
import { assertProjectAccess, audit, isWorkspaceAdmin, projectAccess } from '../access.js';
import {
  quantizeDocxTemplate,
  quantizeMarkdownTemplate,
  renderMarkdownToDocxDeterministic,
  renderMarkdownToPdfPureNode,
  reportStorageDir,
} from '../report-docx.js';
import { createReportImageResolver } from '../report-images.js';
import { computeReportSyncDiff } from '../report-sync.js';
import { generateAndSaveProjectVisual } from '../report-charts.js';
import { exportWordAsPdf, WordPdfFontsUnavailableError } from '../report-word-pdf.js';
import { defaultWordLayout, inspectWordLayout, ReportWordError, resolveWordFields, unpackReportWord, validateWordLayout } from '../report-word-layout.js';
import { assertTemplateEditor, optimizationState, queueTemplateOptimization } from '../report-template-optimization.js';
import { captureWordSnapshot } from '../report-word-snapshot.js';

const MAX_TEMPLATE_BYTES = 32 * 1024 * 1024;

export async function reportRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;

  // ── 1. Report Templates CRUD ────────────────────────────────────────────────
  app.get('/api/v1/report-templates', { schema: { tags: ['Reports'] } }, async (request) => {
    requirePermission(request, 'projects:read');
    const data = await db
      .select()
      .from(reportTemplates)
      .orderBy(desc(reportTemplates.updatedAt), desc(reportTemplates.createdAt));
    return { data };
  });

  app.post('/api/v1/report-templates', { schema: { tags: ['Reports'] } }, async (request, reply) => {
    const actor = requirePermission(request, 'projects:read');
    const parts = request.parts({ limits: { fileSize: MAX_TEMPLATE_BYTES, files: 1 } });
    let title = '';
    let description = '';
    let optimize = false;
    let providerId = '';
    let modelId = '';
    let uploadedFilename = '';
    let contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    let size = 0;
    let sha256 = '';
    const templateId = randomUUID();
    const templatesDir = await reportStorageDir(config.dataDirectory, 'templates');
    let fileExt = '.docx';
    let destination = path.join(templatesDir, `${templateId}.docx`);
    let fileWritten = false;
    let templateSaved = false;

    try {
      for await (const part of parts) {
        if (part.type === 'field') {
          if (part.fieldname === 'title') title = String(part.value ?? '').trim().slice(0, 200);
          if (part.fieldname === 'description')
            description = String(part.value ?? '').trim().slice(0, 4000);
          if (part.fieldname === 'optimize') optimize = part.value === 'true';
          if (part.fieldname === 'providerId') providerId = String(part.value ?? '').trim();
          if (part.fieldname === 'modelId') modelId = String(part.value ?? '').trim();
        } else if (part.type === 'file') {
          uploadedFilename = sanitizeUploadFilename(part.filename || 'template.docx');
          const lowerName = uploadedFilename.toLowerCase();
          const isMd = lowerName.endsWith('.md') || lowerName.endsWith('.markdown');
          const isDocx = lowerName.endsWith('.docx');
          if (!isMd && !isDocx) {
            throw new HttpError(400, 'TEMPLATE_INVALID', '仅支持上传 .docx 或 .md 格式的模板文件');
          }
          fileExt = isMd ? '.md' : '.docx';
          destination = path.join(templatesDir, `${templateId}${fileExt}`);
          contentType = isMd
            ? 'text/markdown; charset=utf-8'
            : part.mimetype ||
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
          const hash = createHash('sha256');
          fileWritten = true;
          await pipeline(
            part.file,
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                size += chunk.length;
                hash.update(chunk);
                callback(null, chunk);
              },
            }),
            createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
          );
          if (part.file.truncated) {
            throw new HttpError(413, 'TEMPLATE_TOO_LARGE', '模板文件不能超过 32 MB');
          }
          sha256 = hash.digest('hex');
        }
      }
      if (!fileWritten || size === 0) {
        throw new HttpError(400, 'TEMPLATE_FILE_REQUIRED', '请上传模板文件（.docx 或 .md）');
      }
      const isMd = fileExt === '.md';
      const finalTitle = title || path.basename(uploadedFilename, path.extname(uploadedFilename));
      const quantized = isMd
        ? await quantizeMarkdownTemplate(destination)
        : await quantizeDocxTemplate(destination);
      if (quantized.structureSummary.error || (!isMd && !quantized.structureSummary.word))
        throw new HttpError(
          422,
          'TEMPLATE_INVALID',
          isMd ? '无法解析 Markdown 模板文件' : '无法识别 Word 模板，请上传有效的 .docx 文件',
        );
      let wordLayout = null;
      if (!isMd && quantized.structureSummary.word) {
        const detectedLayout = defaultWordLayout(quantized.structureSummary.word);
        if (detectedLayout) {
          try {
            wordLayout = validateWordLayout(await readFile(destination), detectedLayout);
          } catch (error) {
            if (!(error instanceof ReportWordError)) throw error;
          }
        }
      }
      const [record] = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(reportTemplates)
          .values({
            id: templateId,
            title: finalTitle,
            description,
            filename: uploadedFilename,
            contentType,
            size,
            sha256,
            storageKey: `templates/${templateId}${fileExt}`,
            structureSummary: quantized.structureSummary,
            markdownSpec: quantized.markdownSpec,
            exportRules: quantized.exportRules,
            wordLayout,
            createdBy: actor.id,
          })
          .returning();
        await tx.insert(auditLogs).values(audit(request, 'report_template.create', templateId));
        return inserted;
      });
      templateSaved = true;
      if (!optimize) return reply.code(201).send(record);
      try {
        const optimization = await queueTemplateOptimization(request, services, templateId, {
          providerId: providerId || undefined,
          modelId: modelId || undefined,
        });
        return reply.code(201).send({ ...record, optimizationRunId: optimization.runId });
      } catch (error) {
        request.log.warn({ templateId, err: error }, 'Could not queue report template optimization');
        return reply.code(201).send({ ...record, optimizationError: error instanceof HttpError
          ? error.message : '模板已保存，AI 优化启动失败，可以在详情页重试。' });
      }
    } catch (err) {
      if (fileWritten && !templateSaved) await unlink(destination).catch(() => undefined);
      throw err;
    }
  });

  async function editableTemplate(request: FastifyRequest, id: string) {
    requirePermission(request, 'projects:read');
    const [template] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
    if (!template) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
    return template;
  }

  async function readTemplateWord(storageKey: string) {
    return readFile(path.join(config.dataDirectory, 'reports', storageKey)).catch(() => {
      throw new HttpError(404, 'FILE_NOT_FOUND', '模板原文件缺失');
    });
  }

  app.get('/api/v1/report-templates/:id/word-layout', async (request) => {
    requirePermission(request, 'projects:read');
    const { id } = idParamsSchema.parse(request.params);
    const [template] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
    if (!template) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
    const isMd = /\.m(?:ark)?d(?:own)?$/i.test(template.filename || template.storageKey);
    const word = isMd
      ? null
      : (template.structureSummary.word ??
          inspectWordLayout(unpackReportWord(await readTemplateWord(template.storageKey))));
    return { word, layout: template.wordLayout, revision: template.updatedAt.toISOString() };
  });

  app.get('/api/v1/report-templates/:id/optimization', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const template = await editableTemplate(request, id);
    const [run] = template.optimizationRunId
      ? await db.select().from(runs).where(eq(runs.id, template.optimizationRunId)) : [];
    return optimizationState(template, run);
  });

  app.post('/api/v1/report-templates/:id/optimization', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    await editableTemplate(request, id);
    const body = z
      .object({
        providerId: z.string().min(1).optional(),
        modelId: z.string().min(1).optional(),
      })
      .optional()
      .parse(request.body ?? undefined);
    return reply.code(202).send(await queueTemplateOptimization(request, services, id, body));
  });

  app.post('/api/v1/report-templates/:id/apply-side-draft', async (request) => {
    const actor = requirePermission(request, 'projects:read');
    const { id } = idParamsSchema.parse(request.params);
    const body = z
      .object({
        summary: z.string().trim().min(1).max(300).optional(),
        markdownSpec: z.string().max(200_000).optional(),
        layout: z
          .union([
            z.null(),
            z.object({
              start: z.number().int().min(0),
              end: z.number().int().min(0).nullable(),
              fields: z.record(
                z.string(),
                z.enum(['projectName', 'reportTitle', 'reportDate', 'reportVersion', 'custom']),
              ),
            }),
          ])
          .optional(),
        requestId: z.string().trim().min(1).max(120).optional(),
      })
      .parse(request.body ?? {});

    if (body.markdownSpec === undefined && body.layout === undefined) {
      throw new HttpError(400, 'EMPTY_DRAFT', '修订草案缺少可应用的修改内容');
    }

    const template = await editableTemplate(request, id);
    assertTemplateEditor(template, actor);

    const hasLayout = body.layout !== undefined;
    let validatedLayout: typeof template.wordLayout | undefined = undefined;
    if (body.layout !== undefined) {
      if (body.layout === null) {
        validatedLayout = null;
      } else {
        try {
          validatedLayout = validateWordLayout(
            await readTemplateWord(template.storageKey),
            body.layout,
          );
        } catch (error) {
          if (!(error instanceof ReportWordError)) throw error;
          throw new HttpError(422, 'INVALID_WORD_LAYOUT', error.message);
        }
      }
    }

    const summary = body.summary || 'AI 侧边对话优化模板';
    return db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(reportTemplates)
        .where(eq(reportTemplates.id, id))
        .for('update');
      assertTemplateEditor(current, actor);

      const nextSpec = body.markdownSpec !== undefined ? body.markdownSpec : current.markdownSpec;
      const nextLayout = hasLayout ? (validatedLayout ?? null) : current.wordLayout;
      const [updated] = await tx
        .update(reportTemplates)
        .set({
          markdownSpec: nextSpec,
          wordLayout: nextLayout,
          aiOptimized: true,
          optimizationRunId: null,
          updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
        })
        .where(eq(reportTemplates.id, id))
        .returning();

      const detailParts: string[] = [];
      if (body.markdownSpec !== undefined) detailParts.push('更新了内容规范');
      if (hasLayout) {
        detailParts.push(
          nextLayout
            ? `调整 Word 套版（正文起点 ${nextLayout.start}，${Object.keys(nextLayout.fields).length} 个字段）`
            : '恢复标准 Word 排版',
        );
      }

      await tx.insert(reportTemplateReviews).values({
        id: randomUUID(),
        templateId: id,
        kind: 'revision',
        status: 'resolved',
        authorType: 'ai',
        summary,
        content: detailParts.join('；') || summary,
        previousSpec: current.markdownSpec,
        nextSpec,
        createdBy: actor.id,
      });

      if (body.requestId) {
        const [reqRow] = await tx
          .select()
          .from(sideQuestionRequests)
          .where(eq(sideQuestionRequests.id, body.requestId));
        if (reqRow && reqRow.modelMeta && typeof reqRow.modelMeta.templateDraft === 'object') {
          const prevDraft = reqRow.modelMeta.templateDraft as Record<string, unknown>;
          await tx
            .update(sideQuestionRequests)
            .set({
              modelMeta: {
                ...reqRow.modelMeta,
                templateDraft: {
                  ...prevDraft,
                  appliedAt: new Date().toISOString(),
                },
              },
              updatedAt: new Date(),
            })
            .where(eq(sideQuestionRequests.id, body.requestId));
        }
      }

      await tx.insert(auditLogs).values(
        audit(request, 'report_template.apply_side_draft', id, {
          requestId: body.requestId ?? null,
          hasMarkdownSpec: body.markdownSpec !== undefined,
          hasLayout,
        }),
      );
      return updated;
    });
  });

  app.patch('/api/v1/report-templates/:id/word-layout', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const template = await editableTemplate(request, id);
    const actor = requirePermission(request, 'projects:read');
    const input = reportWordLayoutEditSchema.parse(request.body);
    const requestedLayout = input.layout;
    const layout = requestedLayout === null ? null : await (async () => {
      try {
        return validateWordLayout(await readTemplateWord(template.storageKey), requestedLayout);
      } catch (error) {
        if (!(error instanceof ReportWordError)) throw error;
        throw new HttpError(422, 'INVALID_WORD_LAYOUT', error.message);
      }
    })();
    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(reportTemplates).where(eq(reportTemplates.id, id)).for('update');
      assertTemplateEditor(current, actor);
      if (current.updatedAt.toISOString() !== input.revision)
        throw new HttpError(409, 'TEMPLATE_CHANGED', '模板已变更，请重新加载后确认');
      if (input.runId) {
        const [run] = await tx.select().from(runs).where(eq(runs.id, input.runId));
        if (optimizationState(current, run).status !== 'ready')
          throw new HttpError(409, 'SUGGESTION_CHANGED', 'AI 建议已变更，请重新加载后确认');
      }
      const nextSpec = input.markdownSpec ?? current.markdownSpec;
      const [updated] = await tx.update(reportTemplates).set({
        wordLayout: layout,
        markdownSpec: nextSpec,
        aiOptimized: input.runId ? true : current.aiOptimized,
        optimizationRunId: input.runId ? null : current.optimizationRunId,
        updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
      }).where(eq(reportTemplates.id, id)).returning();
      await tx.insert(reportTemplateReviews).values({
        id: randomUUID(), templateId: id, kind: 'revision', status: 'resolved',
        authorType: input.runId ? 'ai' : 'user',
        summary: input.runId ? '已确认 AI 模板建议' : '已更新 Word 套版配置',
        content: layout ? `正文起点 ${layout.start}，已配置 ${Object.keys(layout.fields).length} 个字段。` : '使用标准排版。',
        previousSpec: current.markdownSpec, nextSpec, createdBy: actor.id,
      });
      await tx.insert(auditLogs).values(audit(request, 'report_template.apply_word_layout', id, {
        runId: input.runId ?? null, previousLayout: current.wordLayout, layout,
      }));
      return updated;
    });
  });

  app.patch(
    '/api/v1/report-templates/:id',
    { schema: { tags: ['Reports'], params: idParamsSchema, body: reportTemplatePatchSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const patch = reportTemplatePatchSchema.parse(request.body);
      const [existing] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
      if (existing.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '仅模板创建者或管理员可修改模板信息');
      }
      const [updated] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(reportTemplates)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(reportTemplates.id, id))
          .returning();
        if (
          patch.markdownSpec !== undefined &&
          patch.markdownSpec !== existing.markdownSpec
        ) {
          await tx.insert(reportTemplateReviews).values({
            id: randomUUID(),
            templateId: id,
            kind: 'revision',
            status: 'resolved',
            authorType: 'user',
            summary: '人工编辑内容规范',
            content: '在模板配置页手动更新了 Markdown 内容规范。',
            previousSpec: existing.markdownSpec,
            nextSpec: patch.markdownSpec,
            createdBy: actor.id,
          });
        }
        return rows;
      });
      return updated;
    },
  );

  app.get(
    '/api/v1/report-templates/:id/reviews',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const rows = await db
        .select()
        .from(reportTemplateReviews)
        .where(eq(reportTemplateReviews.templateId, id))
        .orderBy(desc(reportTemplateReviews.createdAt))
        .limit(100);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/report-templates/:id/reviews',
    {
      schema: {
        tags: ['Reports'],
        params: idParamsSchema,
        body: reportTemplateReviewCreateSchema,
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const body = reportTemplateReviewCreateSchema.parse(request.body);
      const [existing] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
      const [created] = await db
        .insert(reportTemplateReviews)
        .values({
          id: randomUUID(),
          templateId: id,
          kind: 'comment',
          status: 'open',
          authorType: 'user',
          summary: body.summary || body.content.slice(0, 60),
          content: body.content,
          createdBy: actor.id,
        })
        .returning();
      return reply.code(201).send(created);
    },
  );

  app.patch(
    '/api/v1/report-templates/:id/reviews/:reviewId',
    {
      schema: {
        tags: ['Reports'],
        params: z.object({ id: z.string().min(1), reviewId: z.string().min(1) }),
        body: reportTemplateReviewPatchSchema,
      },
    },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { id, reviewId } = z
        .object({ id: z.string().min(1), reviewId: z.string().min(1) })
        .parse(request.params);
      const body = reportTemplateReviewPatchSchema.parse(request.body);
      const [updated] = await db
        .update(reportTemplateReviews)
        .set({ status: body.status, updatedAt: new Date() })
        .where(
          and(
            eq(reportTemplateReviews.id, reviewId),
            eq(reportTemplateReviews.templateId, id),
          ),
        )
        .returning();
      if (!updated) throw new HttpError(404, 'NOT_FOUND', '评审记录不存在');
      return updated;
    },
  );

  app.post(
    '/api/v1/report-templates/:id/reviews/:reviewId/rollback',
    {
      schema: {
        tags: ['Reports'],
        params: z.object({ id: z.string().min(1), reviewId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id, reviewId } = z
        .object({ id: z.string().min(1), reviewId: z.string().min(1) })
        .parse(request.params);
      const [tpl] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
      if (!tpl) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
      const [review] = await db
        .select()
        .from(reportTemplateReviews)
        .where(
          and(
            eq(reportTemplateReviews.id, reviewId),
            eq(reportTemplateReviews.templateId, id),
          ),
        );
      if (!review || review.previousSpec === null) {
        throw new HttpError(400, 'NO_SNAPSHOT', '该记录没有可回滚的历史规范快照');
      }
      const restoredSpec = review.previousSpec;
      const [updatedTpl] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(reportTemplates)
          .set({ markdownSpec: restoredSpec, updatedAt: new Date() })
          .where(eq(reportTemplates.id, id))
          .returning();
        await tx.insert(reportTemplateReviews).values({
          id: randomUUID(),
          templateId: id,
          kind: 'revision',
          status: 'resolved',
          authorType: 'user',
          summary: `回滚至「${review.summary || '历史版本'}」之前`,
          content: '用户从修订历史执行了规范回滚。',
          previousSpec: tpl.markdownSpec,
          nextSpec: restoredSpec,
          createdBy: actor.id,
        });
        return rows;
      });
      return updatedTpl;
    },
  );

  app.post(
    '/api/v1/report-templates/:id/requantize',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [existing] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
      if (existing.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '仅模板创建者或管理员可重新识别模板');
      }
      const filePath = path.join(config.dataDirectory, 'reports', existing.storageKey);
      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) throw new HttpError(404, 'FILE_NOT_FOUND', '模板原文件缺失');

      const isMd = /\.m(?:ark)?d(?:own)?$/i.test(existing.filename || existing.storageKey);
      const quantized = isMd
        ? await quantizeMarkdownTemplate(filePath)
        : await quantizeDocxTemplate(filePath);
      if (quantized.structureSummary.error)
        throw new HttpError(422, 'TEMPLATE_INVALID', isMd ? '无法识别 Markdown 模板' : '无法识别 Word 模板');
      const [updated] = await db
        .update(reportTemplates)
        .set({
          structureSummary: quantized.structureSummary,
          markdownSpec: existing.markdownSpec || quantized.markdownSpec,
          exportRules: quantized.exportRules,
          updatedAt: new Date(),
        })
        .where(eq(reportTemplates.id, id))
        .returning();
      return updated;
    },
  );

  app.delete(
    '/api/v1/report-templates/:id',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const { storageKey, retained } = await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(reportTemplates).where(eq(reportTemplates.id, id)).for('update');
        assertTemplateEditor(existing, actor);
        const [reference] = await tx.select({ id: reportVersions.id }).from(reportVersions)
          .where(sql`${reportVersions.wordSnapshot}->>'storageKey' = ${existing.storageKey}`).limit(1);
        await tx.delete(reportTemplates).where(eq(reportTemplates.id, id));
        await tx.insert(auditLogs).values(audit(request, 'report_template.delete', id));
        return { storageKey: existing.storageKey, retained: Boolean(reference) };
      });
      if (!retained) await unlink(path.join(config.dataDirectory, 'reports', storageKey)).catch(() => undefined);
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/report-templates/:id/download',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request, reply) => {
      requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [existing] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, id));
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '报告模板不存在');
      const filePath = path.join(config.dataDirectory, 'reports', existing.storageKey);
      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) throw new HttpError(404, 'FILE_NOT_FOUND', '模板文件缺失');
      return reply
        .type(existing.contentType)
        .header(
          'Content-Disposition',
          `attachment; filename="template.docx"; filename*=UTF-8''${encodeURIComponent(existing.filename)}`,
        )
        .send(createReadStream(filePath));
    },
  );

  // ── 2. Project Reports & Versions ───────────────────────────────────────────
  app.get(
    '/api/v1/reports',
    {
      schema: {
        tags: ['Reports'],
        querystring: z.object({ projectId: z.string().min(1).optional() }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = z.object({ projectId: z.string().min(1).optional() }).parse(request.query);
      const accessibleProjects = await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(projectAccess(actor));
      const allowedProjectIds = accessibleProjects.map((p) => p.id);
      if (allowedProjectIds.length === 0) return { data: [] };
      const projectNameById = new Map(accessibleProjects.map((p) => [p.id, p.name]));

      const where = query.projectId
        ? and(
            eq(projectReports.projectId, query.projectId),
            inArray(projectReports.projectId, allowedProjectIds),
            eq(projectReports.createdBy, actor.id),
          )
        : and(
            inArray(projectReports.projectId, allowedProjectIds),
            eq(projectReports.createdBy, actor.id),
          );

      const rows = await db
        .select()
        .from(projectReports)
        .where(where)
        .orderBy(desc(projectReports.updatedAt), desc(projectReports.createdAt))
        .limit(100);
      const templateIds = Array.from(
        new Set(rows.map((r) => r.templateId).filter((v): v is string => Boolean(v))),
      );
      const templateRows = templateIds.length
        ? await db
            .select({ id: reportTemplates.id, title: reportTemplates.title, filename: reportTemplates.filename })
            .from(reportTemplates)
            .where(inArray(reportTemplates.id, templateIds))
        : [];
      const templateById = new Map(templateRows.map((t) => [t.id, t]));

      return {
        data: rows.map((row) => ({
          ...row,
          projectName: projectNameById.get(row.projectId) ?? '',
          templateTitle: row.templateId ? (templateById.get(row.templateId)?.title ?? null) : null,
        })),
      };
    },
  );

  app.post(
    '/api/v1/reports',
    { schema: { tags: ['Reports'], body: projectReportCreateSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const input = projectReportCreateSchema.parse(request.body);
      const project = await assertProjectAccess(db, actor, input.projectId);
      let templateTitle: string | null = null;
      let templateRow: typeof reportTemplates.$inferSelect | null = null;
      if (input.templateId) {
        const [tpl] = await db
          .select()
          .from(reportTemplates)
          .where(eq(reportTemplates.id, input.templateId));
        if (!tpl) throw new HttpError(404, 'TEMPLATE_NOT_FOUND', '所选报告模板不存在');
        templateTitle = tpl.title;
        templateRow = tpl;
      }

      const conversationId = randomUUID();
      const reportId = randomUUID();
      const record = await db.transaction(async (tx) => {
        await tx.insert(conversations).values({
          id: conversationId,
          title: `报告：${input.title}`.slice(0, 200),
          projectId: project.id,
          createdBy: actor.id,
          archived: true,
          approvalPolicy: 'full',
        });
        const [created] = await tx
          .insert(projectReports)
          .values({
            id: reportId,
            projectId: project.id,
            templateId: input.templateId ?? null,
            conversationId,
            title: input.title,
            currentVersion: 0,
            createdBy: actor.id,
          })
          .returning();
        await tx.insert(auditLogs).values(audit(request, 'project_report.create', reportId));
        return created;
      });
      return reply.code(201).send({
        ...record,
        projectName: project.name,
        templateTitle,
        template: templateRow,
        versions: [],
      });
    },
  );

  app.get(
    '/api/v1/reports/:id',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
      if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
      const project = await assertProjectAccess(db, actor, report.projectId);
      if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '无权访问此报告工作区');
      }
      const [versions, templateRow] = await Promise.all([
        db
          .select()
          .from(reportVersions)
          .where(eq(reportVersions.reportId, report.id))
          .orderBy(desc(reportVersions.versionNumber)),
        report.templateId
          ? db
              .select()
              .from(reportTemplates)
              .where(eq(reportTemplates.id, report.templateId))
              .then((rows) => rows[0] ?? null)
          : Promise.resolve(null),
      ]);
      const syncDiff = await computeReportSyncDiff(
        db,
        report.projectId,
        versions[0] ?? null,
      );
      return {
        ...report,
        projectName: project.name,
        templateTitle: templateRow?.title ?? null,
        template: templateRow,
        versions,
        syncDiff,
      };
    },
  );

  app.patch(
    '/api/v1/reports/:id',
    { schema: { tags: ['Reports'], params: idParamsSchema, body: projectReportPatchSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const patch = projectReportPatchSchema.parse(request.body);
      const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
      if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
      await assertProjectAccess(db, actor, report.projectId);
      if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '无权修改此报告');
      }
      const [updated] = await db
        .update(projectReports)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(projectReports.id, id))
        .returning();
      if (patch.archived !== undefined) {
        await db.insert(auditLogs).values(
          audit(request, patch.archived ? 'project_report.archive' : 'project_report.unarchive', id),
        );
      }
      return updated;
    },
  );

  app.delete(
    '/api/v1/reports/:id',
    { schema: { tags: ['Reports'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
      if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
      await assertProjectAccess(db, actor, report.projectId);
      if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '无权删除此报告');
      }
      if (!report.archived) {
        throw new HttpError(409, 'REPORT_ARCHIVE_REQUIRED', '请先归档该报告，再执行彻底删除');
      }
      await db.transaction(async (tx) => {
        await tx.delete(projectReports).where(eq(projectReports.id, id));
        await tx.delete(conversations).where(eq(conversations.id, report.conversationId));
        await tx.insert(auditLogs).values(audit(request, 'project_report.delete', id));
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/v1/reports/:id/versions/manual',
    { schema: { tags: ['Reports'], params: idParamsSchema, body: reportManualVersionSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const input = reportManualVersionSchema.parse(request.body);
      const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
      if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
      await assertProjectAccess(db, actor, report.projectId);
      if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '无权编辑此报告');
      }

      const nextVersion = report.currentVersion + 1;
      const versionId = randomUUID();
      const createdAt = new Date();

      const created = await db.transaction(async (tx) => {
        const wordSnapshot = await captureWordSnapshot(tx, report, { versionNumber: nextVersion, createdAt });
        const [ver] = await tx
          .insert(reportVersions)
          .values({
            id: versionId,
            reportId: report.id,
            versionNumber: nextVersion,
            source: 'manual',
            changeSummary: input.changeSummary || '在线编辑更新',
            docxStorageKey: null,
            pdfStorageKey: null,
            markdownContent: input.markdownContent,
            wordSnapshot,
            createdAt,
            createdBy: actor.id,
          })
          .returning();
        await tx
          .update(projectReports)
          .set({ currentVersion: nextVersion, updatedAt: new Date() })
          .where(eq(projectReports.id, report.id));
        return ver;
      });
      return reply.code(201).send(created);
    },
  );

  app.post('/api/v1/reports/:id/apply-side-draft', async (request) => {
    const actor = requirePermission(request, 'projects:read');
    const { id } = idParamsSchema.parse(request.params);
    const body = z
      .object({
        summary: z.string().trim().min(1).max(300).optional(),
        markdownContent: z.string().min(1).max(500_000),
        requestId: z.string().trim().min(1).max(120).optional(),
      })
      .parse(request.body ?? {});

    const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
    if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
    const project = await assertProjectAccess(db, actor, report.projectId);
    if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
      throw new HttpError(403, 'FORBIDDEN', '无权编辑此报告');
    }

    const appliedAt = new Date();
    const versionId = randomUUID();
    const updatedReport = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(projectReports)
        .where(eq(projectReports.id, id))
        .for('update');
      if (!current) throw new HttpError(404, 'NOT_FOUND', '报告不存在');

      const [prevLatest] = await tx
        .select({ wordSnapshot: reportVersions.wordSnapshot })
        .from(reportVersions)
        .where(eq(reportVersions.reportId, current.id))
        .orderBy(desc(reportVersions.versionNumber))
        .limit(1);
      const nextVersion = current.currentVersion + 1;
      const baseSnapshot = await captureWordSnapshot(tx, current, {
        versionNumber: nextVersion,
        createdAt: appliedAt,
      });
      const wordSnapshot = prevLatest?.wordSnapshot?.fieldValues
        ? { ...baseSnapshot, fieldValues: prevLatest.wordSnapshot.fieldValues }
        : baseSnapshot;
      await tx.insert(reportVersions).values({
        id: versionId,
        reportId: current.id,
        versionNumber: nextVersion,
        source: 'ai',
        changeSummary: body.summary || 'AI 对话修订报告',
        docxStorageKey: null,
        pdfStorageKey: null,
        markdownContent: body.markdownContent,
        wordSnapshot,
        createdAt: appliedAt,
        createdBy: actor.id,
      });
      const [nextRep] = await tx
        .update(projectReports)
        .set({ currentVersion: nextVersion, updatedAt: appliedAt })
        .where(eq(projectReports.id, current.id))
        .returning();

      if (body.requestId) {
        const [reqRow] = await tx
          .select()
          .from(sideQuestionRequests)
          .where(eq(sideQuestionRequests.id, body.requestId));
        if (reqRow?.modelMeta && typeof reqRow.modelMeta.reportDraft === 'object') {
          const prevDraft = reqRow.modelMeta.reportDraft as Record<string, unknown>;
          await tx
            .update(sideQuestionRequests)
            .set({
              modelMeta: {
                ...reqRow.modelMeta,
                reportDraft: {
                  ...prevDraft,
                  appliedAt: appliedAt.toISOString(),
                },
              },
              updatedAt: appliedAt,
            })
            .where(eq(sideQuestionRequests.id, body.requestId));
        }
      }
      await tx.insert(auditLogs).values(
        audit(request, 'project_report.apply_side_draft', current.id, {
          versionNumber: nextVersion,
          requestId: body.requestId ?? null,
        }),
      );
      return nextRep;
    });

    const [versions, templateRow] = await Promise.all([
      db
        .select()
        .from(reportVersions)
        .where(eq(reportVersions.reportId, updatedReport.id))
        .orderBy(desc(reportVersions.versionNumber)),
      updatedReport.templateId
        ? db
            .select()
            .from(reportTemplates)
            .where(eq(reportTemplates.id, updatedReport.templateId))
            .then((rows) => rows[0] ?? null)
        : Promise.resolve(null),
    ]);
    const syncDiff = await computeReportSyncDiff(
      db,
      report.projectId,
      versions[0] ?? null,
    );
    return {
      ...updatedReport,
      projectName: project.name,
      templateTitle: templateRow?.title ?? null,
      template: templateRow,
      versions,
      syncDiff,
    };
  });

  // Update custom template cover/header fieldValues on the latest report version (inline panel + AI tool)
  app.patch('/api/v1/reports/:id/field-values', async (request) => {
    const actor = requirePermission(request, 'projects:read');
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        values: z.record(z.string().max(120), z.string().max(2000)),
      })
      .parse(request.body ?? {});

    const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
    if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
    const project = await assertProjectAccess(db, actor, report.projectId);
    if (report.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
      throw new HttpError(403, 'FORBIDDEN', '无权编辑此报告字段');
    }

    const cleanedValues: Record<string, string> = {};
    for (const [k, v] of Object.entries(body.values)) {
      const key = k.trim();
      if (!key) continue;
      cleanedValues[key] = v.trim();
    }

    const updatedAt = new Date();
    await db.transaction(async (tx) => {
      const [latest] = await tx
        .select()
        .from(reportVersions)
        .where(eq(reportVersions.reportId, report.id))
        .orderBy(desc(reportVersions.versionNumber))
        .limit(1);
      if (!latest) return;
      const baseSnapshot =
        latest.wordSnapshot ??
        (await captureWordSnapshot(tx, report, {
          versionNumber: latest.versionNumber,
          createdAt: latest.createdAt,
        }));
      const mergedFieldValues: Record<string, string> = {
        ...(baseSnapshot.fieldValues ?? {}),
        ...cleanedValues,
      };
      await tx
        .update(reportVersions)
        .set({
          wordSnapshot: { ...baseSnapshot, fieldValues: mergedFieldValues },
          docxStorageKey: null,
          pdfStorageKey: null,
        })
        .where(eq(reportVersions.id, latest.id));
      await tx
        .update(projectReports)
        .set({ updatedAt })
        .where(eq(projectReports.id, report.id));
    });

    const [freshReport, versions, templateRow] = await Promise.all([
      db.select().from(projectReports).where(eq(projectReports.id, report.id)),
      db
        .select()
        .from(reportVersions)
        .where(eq(reportVersions.reportId, report.id))
        .orderBy(desc(reportVersions.versionNumber)),
      report.templateId
        ? db
            .select()
            .from(reportTemplates)
            .where(eq(reportTemplates.id, report.templateId))
            .then((rows) => rows[0] ?? null)
        : Promise.resolve(null),
    ]);
    const syncDiff = await computeReportSyncDiff(
      db,
      report.projectId,
      versions[0] ?? null,
    );
    return {
      ...(freshReport[0] ?? report),
      projectName: project.name,
      templateTitle: templateRow?.title ?? null,
      template: templateRow,
      versions,
      syncDiff,
    };
  });

  // Generate high-res PNG visual charts (risk distribution / penetration route diagram) into project files
  app.post('/api/v1/projects/:id/generate-visual', async (request, reply) => {
    const actor = requirePermission(request, 'projects:read');
    const { id } = idParamsSchema.parse(request.params);
    const body = z
      .object({
        kind: z.enum(['risk_chart', 'attack_graph']),
      })
      .parse(request.body ?? {});
    await assertProjectAccess(db, actor, id);
    const result = await generateAndSaveProjectVisual({
      db,
      dataDirectory: config.dataDirectory,
      projectId: id,
      actorId: actor.id,
      kind: body.kind,
    });
    reply.code(201);
    return result;
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/api/v1/reports/:id/versions/:versionId/file',
    schema: { tags: ['Reports'] },
    handler:
    async (request, reply) => {
      const explicit = request.method === 'POST' ? reportExportRequestSchema.parse(request.body) : null;
      const actor = requirePermission(request, 'projects:read');
      const { id, versionId } = z
        .object({ id: z.string().min(1), versionId: z.string().min(1) })
        .parse(request.params);
      const { type, inline } = z
        .object({
          type: z.enum(['docx', 'pdf', 'md']).default('docx'),
          inline: z.enum(['1', '0']).optional(),
        })
        .parse(request.query);
      const [report] = await db.select().from(projectReports).where(eq(projectReports.id, id));
      if (!report) throw new HttpError(404, 'NOT_FOUND', '报告不存在');
      await assertProjectAccess(db, actor, report.projectId);
      const [version] = await db
        .select()
        .from(reportVersions)
        .where(and(eq(reportVersions.id, versionId), eq(reportVersions.reportId, report.id)));
      if (!version) throw new HttpError(404, 'NOT_FOUND', '报告版本不存在');

      const safeTitle =
        `${report.title}-v${version.versionNumber}`.replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 90);
      if (type === 'md') {
        return reply
          .type('text/markdown; charset=utf-8')
          .header(
            'Content-Disposition',
            `attachment; filename="report-v${version.versionNumber}.md"; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.md`)}`,
          )
          .send(version.markdownContent || '');
      }

      const key = type === 'pdf' ? version.pdfStorageKey : version.docxStorageKey;
      const reportRoot = path.join(config.dataDirectory, 'reports');
      const contentType = type === 'pdf' ? 'application/pdf' :
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const disposition = type === 'pdf' && inline === '1'
        ? `inline; filename="report-v${version.versionNumber}.pdf"`
        : `attachment; filename="report-v${version.versionNumber}.${type}"; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.${type}`)}`;
      const sendFile = (bytes: Buffer) => reply.type(contentType).header('Content-Disposition', disposition).send(bytes);
      const separate = explicit?.mode === 'standard' || explicit?.mode === 'template';
      if (!separate && key) {
        const bytes = await readFile(path.join(reportRoot, key)).catch(() => null);
        if (bytes) return sendFile(bytes);
      }

      const markdown = version.markdownContent.trim();
      const cachedWord = !separate && type === 'pdf' && version.docxStorageKey
        ? path.join(reportRoot, version.docxStorageKey) : null;
      const existingWord = cachedWord && (await stat(cachedWord).catch(() => null))?.isFile() ? cachedWord : null;
      if (!markdown && !existingWord)
        throw new HttpError(422, 'REPORT_CONTENT_REQUIRED', '此报告版本没有可重新排版的正文');

      let snapshot = separate
        ? await captureWordSnapshot(db, report, version)
        : (version.wordSnapshot ?? await db.transaction(async (tx) => {
          const snapshot = await captureWordSnapshot(tx, report, version);
          const [stored] = await tx.update(reportVersions).set({ wordSnapshot: snapshot })
            .where(and(eq(reportVersions.id, version.id), isNull(reportVersions.wordSnapshot))).returning();
          if (stored) return snapshot;
          const [current] = await tx.select().from(reportVersions).where(eq(reportVersions.id, version.id));
          return current?.wordSnapshot ?? snapshot;
        }));
      if ((explicit?.mode === 'template' || explicit?.mode === 'snapshot') && !snapshot.layout)
        throw new HttpError(422, 'TEMPLATE_LAYOUT_REQUIRED', '请先在模板库保存 Word 套版配置');

      const useTemplate = Boolean(snapshot.layout && snapshot.storageKey && explicit?.mode !== 'standard');
      const standardFields: Record<string, string> = {
        项目名称: snapshot.values.projectName, 报告标题: snapshot.values.reportTitle,
        报告日期: snapshot.values.reportDate, 版本号: snapshot.values.reportVersion,
        ...(explicit?.values ?? {}),
      };
      const reportText = (text?: string) => text?.replace(/\{\{\s*([^{}]+?)\s*\}\}/g,
        (_match, name: string) => Object.hasOwn(standardFields, name) ? standardFields[name] : '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      const rules = snapshot.exportRules ? {
        ...snapshot.exportRules,
        pageHeader: reportText(snapshot.exportRules.pageHeader),
        pageFooter: reportText(snapshot.exportRules.pageFooter),
      } : null;
      const versionDir = await reportStorageDir(config.dataDirectory, 'versions', report.id);
      const scratch = await mkdtemp(path.join(versionDir, '.export-'));
      try {
        if (explicit?.mode === 'snapshot' && useTemplate && explicit.values && Object.keys(explicit.values).length > 0) {
          const mergedRaw = { ...(snapshot.fieldValues ?? {}), ...explicit.values };
          const values = resolveWordFields(snapshot, mergedRaw);
          snapshot = await db.transaction(async (tx) => {
            const [current] = await tx.select().from(reportVersions).where(eq(reportVersions.id, version.id)).for('update');
            if (!current?.wordSnapshot) throw new HttpError(404, 'NOT_FOUND', '报告版本不存在');
            const filled = { ...current.wordSnapshot, fieldValues: values };
            await tx.update(reportVersions).set({ wordSnapshot: filled }).where(eq(reportVersions.id, version.id));
            return filled;
          });
        }
        const resolveImage = createReportImageResolver({
          services,
          projectId: report.projectId,
          reportId: report.id,
          actor,
        });
        const docx = path.join(scratch, 'report.docx');
        const pdf = path.join(scratch, 'report.pdf');
        const convert = type === 'pdf' && (useTemplate || (!markdown && existingWord));
        let rendered = type === 'docx' ? docx : pdf;
        if (type === 'docx' || (convert && !existingWord)) {
          const word = useTemplate && snapshot.storageKey && snapshot.layout
            ? { original: await readTemplateWord(snapshot.storageKey), layout: snapshot.layout,
                values: resolveWordFields(snapshot, separate ? explicit?.values ?? {} : {}) }
            : undefined;
          if (!await renderMarkdownToDocxDeterministic(markdown, docx, { exportRules: rules, word, resolveImage }))
            throw new HttpError(422, 'EXPORT_FAILED', 'Word 渲染失败');
        }
        if (convert) {
          const result = await exportWordAsPdf(existingWord || docx, scratch).catch(() => null);
          if (result) {
            rendered = result;
          } else if (
            markdown &&
            (await renderMarkdownToPdfPureNode(markdown, pdf, {
              title: report.title,
              exportRules: rules,
              resolveImage,
            }))
          ) {
            rendered = pdf;
          } else {
            throw new HttpError(503, 'WORD_PDF_UNAVAILABLE', 'Word 转 PDF 暂不可用。可先下载 Word，或选择标准排版 PDF。');
          }
        } else if (type === 'pdf' && !await renderMarkdownToPdfPureNode(markdown, pdf, {
          title: report.title, exportRules: rules, resolveImage,
        })) {
          throw new HttpError(422, 'EXPORT_FAILED', 'PDF 渲染失败');
        }
        const bytes = await readFile(rendered);
        const stamp = separate ? randomUUID() : 'snapshot';
        const finalFile = path.join(versionDir, `v${version.versionNumber}-${version.id}-${stamp}.${type}`);
        await rename(rendered, finalFile);
        const storageKey = path.relative(reportRoot, finalFile);
        if (separate) {
          await db.insert(auditLogs).values(audit(request, 'report_version.regenerate', version.id, {
            mode: explicit.mode, type, storageKey, templateRevision: snapshot.revision,
          })).catch(async (error) => {
            await unlink(finalFile).catch(() => undefined);
            throw error;
          });
        } else {
          await db.update(reportVersions)
            .set(type === 'pdf' ? { pdfStorageKey: storageKey } : { docxStorageKey: storageKey })
            .where(eq(reportVersions.id, version.id));
        }
        return sendFile(bytes);
      } catch (error) {
        if (error instanceof WordPdfFontsUnavailableError)
          throw new HttpError(503, 'WORD_PDF_UNAVAILABLE', error.message);
        if (!(error instanceof ReportWordError)) throw error;
        throw new HttpError(422, 'WORD_LAYOUT_EXPORT_FAILED', error.message);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
  });
}
