-- 0008_payment_types: the ways each business takes money outside Tala (its card terminal, a
-- bank transfer), offered at the register and told apart in reports. Every business starts
-- with "Card". Generated from prisma/schema.prisma, plus data and constraints at the end.

-- AlterEnum
ALTER TYPE "tala"."payment_method" ADD VALUE 'OTHER';

-- AlterTable
ALTER TABLE "tala"."payment" ADD COLUMN     "payment_type_id" UUID;

-- CreateTable
CREATE TABLE "tala"."payment_type" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "method" "tala"."payment_method" NOT NULL,
    "require_reference" BOOLEAN NOT NULL DEFAULT false,
    "position" SMALLINT NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_type_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_type_tenant_id_id_key" ON "tala"."payment_type"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."payment" ADD CONSTRAINT "payment_tenant_id_payment_type_id_fkey" FOREIGN KEY ("tenant_id", "payment_type_id") REFERENCES "tala"."payment_type"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."payment_type" ADD CONSTRAINT "payment_type_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every business starts with "Card": its own card terminal, as the register offered before.
INSERT INTO "tala"."payment_type" ("id", "tenant_id", "name", "method", "updated_at")
SELECT gen_random_uuid(), t."id", 'Card', 'CARD', CURRENT_TIMESTAMP
FROM "tala"."tenant" t;

-- Card payments already recorded from a terminal belong to it.
UPDATE "tala"."payment" p
SET "payment_type_id" = pt."id"
FROM "tala"."payment_type" pt
WHERE pt."tenant_id" = p."tenant_id" AND p."provider" = 'external' AND p."method" = 'CARD';

ALTER TABLE "tala"."payment_type" ADD CONSTRAINT "payment_type_name_present" CHECK (length(trim("name")) > 0);
ALTER TABLE "tala"."payment_type" ADD CONSTRAINT "payment_type_not_cash" CHECK ("method" <> 'CASH');
ALTER TABLE "tala"."payment" ADD CONSTRAINT "payment_type_is_external"
  CHECK ("payment_type_id" IS NULL OR "provider" = 'external');
