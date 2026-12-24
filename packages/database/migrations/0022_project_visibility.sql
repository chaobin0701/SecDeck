ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'workspace' NOT NULL;
