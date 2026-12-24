WITH ranked_names AS (
	SELECT
		"id",
		row_number() OVER (
			PARTITION BY lower("name")
			ORDER BY "created_at", "id"
		) AS duplicate_rank
	FROM "user"
)
UPDATE "user" AS account
SET
	"name" = left(account."name", 91) || ' ' || substr(md5(account."id"), 1, 8),
	"updated_at" = now()
FROM ranked_names
WHERE account."id" = ranked_names."id"
	AND ranked_names.duplicate_rank > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX "user_name_ci_unique" ON "user" USING btree (lower("name"));
