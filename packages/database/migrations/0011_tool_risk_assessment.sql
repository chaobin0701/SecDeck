ALTER TABLE "tool_calls" ADD COLUMN "risk_assessment" jsonb;
UPDATE "resources"
SET "config" = jsonb_set("config", '{requiresApproval}', 'false'::jsonb, true)
WHERE "kind" = 'tools'
  AND "config"->>'adapter' = 'native'
  AND "config"->>'executor' IN ('write', 'edit')
  AND "config"->>'requiresApproval' = 'true';
