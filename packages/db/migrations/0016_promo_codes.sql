-- Promo codes (docs/design/promotions.md §8): a promotion is applied automatically (when paying a
-- certain way) or when its code is entered. Codes are stored in capitals and unique per business.

-- CreateEnum
CREATE TYPE "tala"."promotion_trigger" AS ENUM ('AUTOMATIC', 'CODE');

-- AlterTable
ALTER TABLE "tala"."order_discount" ADD COLUMN     "code" TEXT;

-- AlterTable
ALTER TABLE "tala"."promotion" ADD COLUMN     "code" TEXT,
ADD COLUMN     "max_redemptions" INTEGER,
ADD COLUMN     "trigger" "tala"."promotion_trigger" NOT NULL DEFAULT 'AUTOMATIC';

-- CreateIndex
CREATE UNIQUE INDEX "promotion_tenant_id_code_key" ON "tala"."promotion"("tenant_id", "code");

ALTER TABLE "tala"."promotion"
  ADD CONSTRAINT "promotion_code_check"
    CHECK (("trigger" = 'CODE') = ("code" IS NOT NULL) AND "code" = upper("code")),
  ADD CONSTRAINT "promotion_max_redemptions_check"
    CHECK ("max_redemptions" IS NULL OR "max_redemptions" > 0);
