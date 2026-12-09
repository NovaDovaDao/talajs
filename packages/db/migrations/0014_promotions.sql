-- 0014_promotions: add-only. Promotions (rules a business sets up) and the discounts they put on
-- order lines (docs/design/promotions.md). Generated from prisma/schema.prisma, without the diff's
-- drop of the hand-written change_log index, plus the NOT NULL and CHECK constraints at the end.

-- CreateEnum
CREATE TYPE "tala"."promotion_status" AS ENUM ('ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "tala"."discount_source" AS ENUM ('PROMOTION', 'MANUAL');

-- CreateTable
CREATE TABLE "tala"."promotion" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "reward" JSONB NOT NULL,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "store_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "priority" INTEGER NOT NULL DEFAULT 0,
    "status" "tala"."promotion_status" NOT NULL DEFAULT 'ACTIVE',
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "promotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."order_discount" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "source" "tala"."discount_source" NOT NULL,
    "promotion_id" UUID,
    "payment_id" UUID,
    "label" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "added_line" BOOLEAN NOT NULL DEFAULT false,
    "applied_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" TEXT,
    "removed_reason" TEXT,

    CONSTRAINT "order_discount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "promotion_tenant_id_status_idx" ON "tala"."promotion"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_tenant_id_id_key" ON "tala"."promotion"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "order_discount_tenant_id_order_id_idx" ON "tala"."order_discount"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "order_discount_tenant_id_promotion_id_idx" ON "tala"."order_discount"("tenant_id", "promotion_id");

-- CreateIndex
CREATE INDEX "order_discount_tenant_id_payment_id_idx" ON "tala"."order_discount"("tenant_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_discount_tenant_id_id_key" ON "tala"."order_discount"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."promotion" ADD CONSTRAINT "promotion_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "tala"."order"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_tenant_id_line_id_fkey" FOREIGN KEY ("tenant_id", "line_id") REFERENCES "tala"."order_line"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_tenant_id_promotion_id_fkey" FOREIGN KEY ("tenant_id", "promotion_id") REFERENCES "tala"."promotion"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "tala"."payment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written.
ALTER TABLE "tala"."promotion" ALTER COLUMN "store_ids" SET NOT NULL;
ALTER TABLE "tala"."order_discount" ADD CONSTRAINT "order_discount_amount_minor_check" CHECK ("amount_minor" >= 0);
