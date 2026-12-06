-- 0012_order_refunded: add-only. Orders keep the total of their successful refunds, so the
-- orders list can filter (refunded, partly refunded) and sum by it. Backfilled from refunds.
-- Generated from prisma/schema.prisma, plus the backfill at the end.

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "refunded_minor" INTEGER NOT NULL DEFAULT 0;

-- Orders refunded before this migration.
UPDATE "tala"."order" o SET "refunded_minor" = r.total
FROM (
  SELECT p."tenant_id", p."order_id", sum(r."amount_minor")::int AS total
  FROM "tala"."refund" r
  JOIN "tala"."payment" p ON p."tenant_id" = r."tenant_id" AND p."id" = r."payment_id"
  WHERE r."status" = 'SUCCESS'
  GROUP BY p."tenant_id", p."order_id"
) r
WHERE o."tenant_id" = r."tenant_id" AND o."id" = r."order_id";
