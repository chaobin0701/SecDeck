-- Bundle C: /btw Side Questions & Entity-bound lightweight conversations
CREATE TABLE IF NOT EXISTS "side_question_sessions" (
  "session_key" text PRIMARY KEY NOT NULL,
  "conversation_id" text REFERENCES "conversations"("id") ON DELETE cascade,
  "run_id" text,
  "version" integer DEFAULT 0 NOT NULL,
  "generation" integer DEFAULT 0 NOT NULL,
  "snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "side_question_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "ordinal" serial NOT NULL,
  "session_key" text NOT NULL REFERENCES "side_question_sessions"("session_key") ON DELETE cascade,
  "generation" integer DEFAULT 0 NOT NULL,
  "client_request_id" text,
  "question" text NOT NULL,
  "answer" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'running' NOT NULL,
  "error" text DEFAULT '' NOT NULL,
  "model_meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "side_q_req_session_idx"
  ON "side_question_requests" ("session_key", "generation", "ordinal");
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "context_entity_type" text;
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "context_entity_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_entity_idx"
  ON "conversations" ("context_entity_type", "context_entity_id");
--> statement-breakpoint

-- Bundle D: Finding 9-state lifecycle, remarks, report dirty-check, retests & cases
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "remark" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "report_markdown" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "report_conversation_id" text REFERENCES "conversations"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "evidence_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "report_evidence_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "findings" ADD COLUMN IF NOT EXISTS "node_id" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finding_retests" (
  "id" text PRIMARY KEY NOT NULL,
  "finding_id" text NOT NULL REFERENCES "findings"("id") ON DELETE cascade,
  "conversation_id" text REFERENCES "conversations"("id") ON DELETE set null,
  "status" text DEFAULT 'pending' NOT NULL,
  "verdict" text DEFAULT '' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "summary" text DEFAULT '' NOT NULL,
  "evidence" text DEFAULT '' NOT NULL,
  "error" text DEFAULT '' NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finding_retests_finding_idx"
  ON "finding_retests" ("finding_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finding_cases" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "severity" text DEFAULT 'medium' NOT NULL,
  "report_markdown" text DEFAULT '' NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finding_cases_project_idx"
  ON "finding_cases" ("project_id", "active");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finding_case_members" (
  "finding_id" text PRIMARY KEY NOT NULL REFERENCES "findings"("id") ON DELETE cascade,
  "case_id" text NOT NULL REFERENCES "finding_cases"("id") ON DELETE cascade,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finding_case_members_case_idx"
  ON "finding_case_members" ("case_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finding_case_blocks" (
  "left_id" text NOT NULL REFERENCES "findings"("id") ON DELETE cascade,
  "right_id" text NOT NULL REFERENCES "findings"("id") ON DELETE cascade,
  "reason" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("left_id", "right_id")
);
--> statement-breakpoint

-- Bundle E: 7-kind exploration graph, cold-digest compaction & project intelligence vault
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "exploration_round" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "node_kind" text DEFAULT 'fact' NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "content_version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "cold_since_round" integer;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_intelligence" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "node_id" text,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "content" text NOT NULL,
  "evidence" text DEFAULT '' NOT NULL,
  "confidence" text DEFAULT 'observed' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "asset_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "fingerprint" text NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_intel_unique_fp_idx"
  ON "project_intelligence" ("project_id", "kind", "fingerprint");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_intel_project_idx"
  ON "project_intelligence" ("project_id", "kind", "created_at");
