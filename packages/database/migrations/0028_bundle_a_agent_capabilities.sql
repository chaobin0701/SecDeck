CREATE TABLE IF NOT EXISTS "agent_capability_visibility" (
  "id" text PRIMARY KEY NOT NULL,
  "agent_id" text NOT NULL REFERENCES "resources"("id") ON DELETE cascade,
  "resource_kind" text NOT NULL,
  "resource_id" text NOT NULL,
  "sub_tool_name" text DEFAULT '' NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "deferred" boolean DEFAULT false NOT NULL,
  "gate_skill_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_cap_vis_unique_idx"
  ON "agent_capability_visibility" ("agent_id", "resource_kind", "resource_id", "sub_tool_name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_cap_vis_agent_idx"
  ON "agent_capability_visibility" ("agent_id", "resource_kind");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "capability_usage_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "capability_key" text NOT NULL,
  "agent_id" text,
  "project_id" text,
  "conversation_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cap_usage_kind_key_idx"
  ON "capability_usage_logs" ("kind", "capability_key", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cap_usage_agent_idx"
  ON "capability_usage_logs" ("agent_id", "created_at");
