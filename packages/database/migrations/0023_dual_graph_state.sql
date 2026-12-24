ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "graph_layer" text DEFAULT 'exploration' NOT NULL;
ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "exploration_state" text DEFAULT 'unexplored' NOT NULL;
ALTER TABLE "project_facts" ADD COLUMN IF NOT EXISTS "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;
