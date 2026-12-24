CREATE TABLE IF NOT EXISTS "project_goals" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "vuln_class" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "priority" integer DEFAULT 5 NOT NULL,
  "linked_finding_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source_conversation_id" text REFERENCES "conversations"("id") ON DELETE set null,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_goals_project_idx"
  ON "project_goals" ("project_id", "status", "priority");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_constraints" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "text" text NOT NULL,
  "origin" text DEFAULT 'manual' NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_constraints_project_idx"
  ON "project_constraints" ("project_id", "kind");
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "segment_index" integer DEFAULT 0 NOT NULL;
