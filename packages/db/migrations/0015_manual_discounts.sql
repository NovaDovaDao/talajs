-- 0015_manual_discounts: add-only. Manual discounts (an amount or a percentage, on a line or the
-- whole order) and the business's staff limit and reasons (docs/design/promotions.md, phase 2).
-- Generated from prisma/schema.prisma, without the diff's drop of the hand-written change_log
-- index, plus the backfill, NOT NULL and CHECK constraints at the end.

-- CreateEnum
CREATE TYPE "tala"."discount_kind" AS ENUM ('AMOUNT', 'PERCENT');

-- AlterTable
ALTER TABLE "tala"."order_discount" ADD COLUMN     "approved_by" TEXT,
ADD COLUMN     "kind" "tala"."discount_kind" NOT NULL DEFAULT 'AMOUNT',
ADD COLUMN     "value" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "line_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "tala"."tenant" ADD COLUMN     "discount_reasons" TEXT[] DEFAULT ARRAY['Staff meal', 'Regular customer', 'Made wrong', 'Manager''s call']::TEXT[],
ADD COLUMN     "staff_discount_limit_bps" SMALLINT NOT NULL DEFAULT 1000;


-- Hand-written. Promotion discounts so far are fixed amounts.
UPDATE "tala"."order_discount" SET "value" = "amount_minor";
ALTER TABLE "tala"."tenant" ALTER COLUMN "discount_reasons" SET NOT NULL;
ALTER TABLE "tala"."tenant" ADD CONSTRAINT "tenant_staff_discount_limit_bps_check" CHECK ("staff_discount_limit_bps" BETWEEN 0 AND 10000);
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_value_check" CHECK ("value" >= 0 AND ("kind" = 'AMOUNT' OR "value" <= 10000));
