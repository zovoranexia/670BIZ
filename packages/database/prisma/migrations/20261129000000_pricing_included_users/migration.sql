-- Managed plans: users covered by the base hosting fee. It lived only in code (packages/shared pricing), so the database
-- could not price a plan on its own. Nullable; existing sample plans are backfilled so behaviour does not change.
ALTER TABLE "PricingPlan" ADD COLUMN "includedUsers" INTEGER;

UPDATE "PricingPlan" SET "includedUsers" = 25 WHERE "key" = 'managed-business' AND "model" = 'MANAGED_HYBRID' AND "includedUsers" IS NULL;
UPDATE "PricingPlan" SET "includedUsers" = 100 WHERE "key" = 'managed-enterprise' AND "model" = 'MANAGED_HYBRID' AND "includedUsers" IS NULL;
