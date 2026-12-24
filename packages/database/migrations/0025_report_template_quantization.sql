ALTER TABLE "report_templates" ADD COLUMN IF NOT EXISTS "markdown_spec" text DEFAULT '' NOT NULL;
ALTER TABLE "report_templates" ADD COLUMN IF NOT EXISTS "export_rules" jsonb DEFAULT '{}'::jsonb NOT NULL;
