UPDATE "runs" SET "snapshot" = jsonb_set("snapshot", '{legacyWorkflowId}', to_jsonb("workflow_id")) WHERE "workflow_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "workflow_id";
--> statement-breakpoint
DELETE FROM "resources" WHERE "kind" = 'workflows';
--> statement-breakpoint
UPDATE "resources" SET "config" = jsonb_set("config", '{instructions}', to_jsonb('你是 SentinelForge 的核心安全分析 Agent。使用可用工具和技能，依据证据完成任务，遵守项目允许范围，清楚区分推测与确认的发现。'::text)), "updated_at" = now()
WHERE "id" = 'agent-coordinator' AND "kind" = 'agents' AND "config"->>'instructions' = '你是 SentinelForge 的安全分析协调代理。依据证据进行分析，遵守项目允许范围，在需要时委派子任务。清楚区分推测与确认的发现。';
