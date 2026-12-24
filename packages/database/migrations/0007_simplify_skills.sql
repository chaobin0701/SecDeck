UPDATE "resources"
SET "config" = jsonb_build_object(
  'description', CASE
    WHEN jsonb_typeof("config"->'description') = 'string' THEN left("config"->>'description', 1024)
    ELSE ''
  END,
  'instructions', CASE
    WHEN jsonb_typeof("config"->'instructions') = 'string' THEN "config"->>'instructions'
    ELSE ''
  END
), "updated_at" = now()
WHERE "kind" = 'skills';
