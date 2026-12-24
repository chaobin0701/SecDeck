ALTER TABLE "messages" ADD COLUMN "run_id" text;--> statement-breakpoint
CREATE INDEX "message_run_idx" ON "messages" USING btree ("run_id");