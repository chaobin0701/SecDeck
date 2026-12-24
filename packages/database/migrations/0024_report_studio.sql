CREATE TABLE IF NOT EXISTS "report_templates" (
  "id" text PRIMARY KEY NOT NULL,
  "title" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "filename" text NOT NULL,
  "content_type" text DEFAULT 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' NOT NULL,
  "size" integer DEFAULT 0 NOT NULL,
  "sha256" text DEFAULT '' NOT NULL,
  "storage_key" text NOT NULL,
  "structure_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_by" text NOT NULL REFERENCES "user"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "project_reports" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "template_id" text REFERENCES "report_templates"("id") ON DELETE SET NULL,
  "conversation_id" text NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "current_version" integer DEFAULT 0 NOT NULL,
  "created_by" text NOT NULL REFERENCES "user"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "project_reports_project_idx" ON "project_reports" ("project_id");
CREATE INDEX IF NOT EXISTS "project_reports_conversation_idx" ON "project_reports" ("conversation_id");

CREATE TABLE IF NOT EXISTS "report_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "report_id" text NOT NULL REFERENCES "project_reports"("id") ON DELETE CASCADE,
  "version_number" integer NOT NULL,
  "source" text DEFAULT 'ai' NOT NULL,
  "change_summary" text DEFAULT '' NOT NULL,
  "docx_storage_key" text,
  "pdf_storage_key" text,
  "markdown_content" text DEFAULT '' NOT NULL,
  "created_by" text NOT NULL REFERENCES "user"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "report_versions_report_idx" ON "report_versions" ("report_id", "version_number");
