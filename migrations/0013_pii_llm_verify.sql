-- PII: Claude Sonnet second-opinion on detector finds (0013).
-- Columns also materialize via drizzle-kit db:push; idempotent, safe to re-run.

ALTER TABLE "pii_entities" ADD COLUMN IF NOT EXISTS "llm_verdict" text;
ALTER TABLE "pii_entities" ADD COLUMN IF NOT EXISTS "llm_reason" text;
ALTER TABLE "pii_entities" ADD COLUMN IF NOT EXISTS "llm_checked_at" timestamp;

ALTER TABLE "pii_settings" ADD COLUMN IF NOT EXISTS "llm_verify_enabled" boolean NOT NULL DEFAULT true;
