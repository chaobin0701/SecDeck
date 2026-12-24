ALTER TABLE "report_templates" ADD COLUMN "word_layout" jsonb;
--> statement-breakpoint
ALTER TABLE "report_templates" ADD COLUMN "optimization_run_id" text REFERENCES "runs"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "report_versions" ADD COLUMN "word_snapshot" jsonb;
