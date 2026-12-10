-- Price changes: new prices for many variants at once, now or at a set time.

-- CreateEnum
CREATE TYPE "tala"."price_change_status" AS ENUM ('SCHEDULED', 'APPLIED', 'CANCELED');

-- CreateTable
CREATE TABLE "tala"."price_change" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "effective_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "tala"."price_change_status" NOT NULL DEFAULT 'SCHEDULED',
    "changes" JSONB NOT NULL,
    "applied_at" TIMESTAMPTZ(3),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "price_change_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "price_change_status_effective_at_idx" ON "tala"."price_change"("status", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "price_change_tenant_id_id_key" ON "tala"."price_change"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."price_change" ADD CONSTRAINT "price_change_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tala"."price_change"
  ADD CONSTRAINT "price_change_applied_check" CHECK (("status" = 'APPLIED') = ("applied_at" IS NOT NULL));
