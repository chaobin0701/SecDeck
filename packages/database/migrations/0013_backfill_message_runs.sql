UPDATE "messages" AS "message"
SET "run_id" = "run"."id"
FROM "runs" AS "run"
WHERE "message"."run_id" IS NULL
  AND "message"."conversation_id" = "run"."conversation_id"
  AND "message"."id" = "run"."id" || ':user';
--> statement-breakpoint
UPDATE "messages" AS "message"
SET "run_id" = "matched"."run_id"
FROM (
  SELECT DISTINCT ON ("conversation_id", "created_at", "data" ->> 'content')
    "conversation_id",
    "created_at",
    "data" ->> 'content' AS "content",
    "run_id"
  FROM "run_events"
  WHERE "type" = 'message.committed'
  ORDER BY
    "conversation_id",
    "created_at",
    "data" ->> 'content',
    "seq" DESC
) AS "matched"
WHERE "message"."run_id" IS NULL
  AND "message"."role" IN ('assistant', 'tool')
  AND "message"."conversation_id" = "matched"."conversation_id"
  AND "message"."created_at" = "matched"."created_at"
  AND "message"."content" = "matched"."content";
