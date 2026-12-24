ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "custom_headers" jsonb DEFAULT '[]'::jsonb NOT NULL;
