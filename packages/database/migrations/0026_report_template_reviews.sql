ALTER TABLE "report_templates" ADD COLUMN IF NOT EXISTS "ai_optimized" boolean DEFAULT false NOT NULL;

CREATE TABLE IF NOT EXISTS "report_template_reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"template_id" text NOT NULL,
	"kind" text DEFAULT 'comment' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"author_type" text DEFAULT 'ai' NOT NULL,
	"conversation_id" text,
	"summary" text DEFAULT '' NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"previous_spec" text,
	"next_spec" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$ BEGIN
 ALTER TABLE "report_template_reviews" ADD CONSTRAINT "report_template_reviews_template_id_report_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."report_templates"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "report_template_reviews" ADD CONSTRAINT "report_template_reviews_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "report_template_reviews" ADD CONSTRAINT "report_template_reviews_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "report_template_reviews_tpl_idx" ON "report_template_reviews" USING btree ("template_id","created_at");
