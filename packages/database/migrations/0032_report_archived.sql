ALTER TABLE "project_reports" ADD COLUMN IF NOT EXISTS "archived" boolean NOT NULL DEFAULT false;
