-- 0013_fiscal_test_stage: add-only. For a tax authority's test stage: manual transmission (a
-- business sends documents by hand and records the results; new status MANUAL), a simulated
-- outage in the test environment, and which environment each document was issued for (test
-- progress counts test documents). Generated from prisma/schema.prisma, plus a constraint and a
-- backfill at the end.

-- AlterEnum
ALTER TYPE "tala"."fiscal_status" ADD VALUE 'MANUAL';

-- AlterTable
ALTER TABLE "tala"."fiscal_account" ADD COLUMN     "outage_until" TIMESTAMPTZ(3),
ADD COLUMN     "transmission" TEXT NOT NULL DEFAULT 'automatic';

-- AlterTable
ALTER TABLE "tala"."fiscal_document" ADD COLUMN     "production" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "tala"."fiscal_account" ADD CONSTRAINT "fiscal_account_transmission"
  CHECK ("transmission" IN ('automatic', 'manual'));

-- Documents issued before this migration: as the business's account is set now.
UPDATE "tala"."fiscal_document" d SET "production" = a."production"
FROM "tala"."fiscal_account" a WHERE a."tenant_id" = d."tenant_id";
