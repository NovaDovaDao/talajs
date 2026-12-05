-- 0010_fiscal_documents: official documents from a tax authority (e.g. electronic invoices),
-- through a fiscal adapter: the business's account, its documents and events, the counters
-- behind their numbers, and customers' tax details for business invoices. Generated from
-- prisma/schema.prisma, plus a constraint at the end.

-- CreateEnum
CREATE TYPE "tala"."fiscal_status" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'CONTINGENCY', 'VOIDED');

-- AlterEnum
ALTER TYPE "tala"."review_kind" ADD VALUE 'FISCAL';

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "tax_profile_id" UUID;

-- AlterTable
ALTER TABLE "tala"."payment_type" ADD COLUMN     "fiscal" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "tala"."store" ADD COLUMN     "fiscal" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "tala"."terminal" ADD COLUMN     "fiscal" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "tala"."fiscal_account" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "adapter" TEXT NOT NULL,
    "status" "tala"."payment_account_status" NOT NULL DEFAULT 'ACTIVE',
    "production" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL DEFAULT '{}',
    "credentials" TEXT,
    "session" TEXT,
    "session_expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fiscal_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."fiscal_document" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "order_id" UUID,
    "kind" TEXT NOT NULL,
    "number" TEXT,
    "external_id" TEXT NOT NULL,
    "status" "tala"."fiscal_status" NOT NULL DEFAULT 'PENDING',
    "stamp" TEXT,
    "document" JSONB NOT NULL,
    "signed" TEXT,
    "response" JSONB,
    "qr_url" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "related_id" UUID,
    "contingency_id" UUID,
    "batch" TEXT,
    "tax_profile_id" UUID,
    "issued_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fiscal_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."fiscal_sequence" (
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "last" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "fiscal_sequence_pkey" PRIMARY KEY ("tenant_id","key")
);

-- CreateTable
CREATE TABLE "tala"."customer_tax_profile" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID,
    "tax_id" TEXT NOT NULL,
    "registration" TEXT,
    "legal_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "activity_code" TEXT,
    "activity" TEXT,
    "address" JSONB NOT NULL DEFAULT '{}',
    "email" TEXT,
    "phone" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_tax_profile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_account_tenant_id_id_key" ON "tala"."fiscal_account"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_account_tenant_id_key" ON "tala"."fiscal_account"("tenant_id");

-- CreateIndex
CREATE INDEX "fiscal_document_tenant_id_order_id_idx" ON "tala"."fiscal_document"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "fiscal_document_tenant_id_status_next_attempt_at_idx" ON "tala"."fiscal_document"("tenant_id", "status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "fiscal_document_tenant_id_issued_at_idx" ON "tala"."fiscal_document"("tenant_id", "issued_at");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_document_tenant_id_id_key" ON "tala"."fiscal_document"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_document_tenant_id_external_id_key" ON "tala"."fiscal_document"("tenant_id", "external_id");

-- CreateIndex
CREATE INDEX "customer_tax_profile_tenant_id_tax_id_idx" ON "tala"."customer_tax_profile"("tenant_id", "tax_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_tax_profile_tenant_id_id_key" ON "tala"."customer_tax_profile"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."order" ADD CONSTRAINT "order_tenant_id_tax_profile_id_fkey" FOREIGN KEY ("tenant_id", "tax_profile_id") REFERENCES "tala"."customer_tax_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_account" ADD CONSTRAINT "fiscal_account_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_document" ADD CONSTRAINT "fiscal_document_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_document" ADD CONSTRAINT "fiscal_document_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "tala"."store"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_document" ADD CONSTRAINT "fiscal_document_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "tala"."order"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_document" ADD CONSTRAINT "fiscal_document_tenant_id_tax_profile_id_fkey" FOREIGN KEY ("tenant_id", "tax_profile_id") REFERENCES "tala"."customer_tax_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."fiscal_sequence" ADD CONSTRAINT "fiscal_sequence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_tax_profile" ADD CONSTRAINT "customer_tax_profile_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_tax_profile" ADD CONSTRAINT "customer_tax_profile_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "tala"."customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tala"."customer_tax_profile" ADD CONSTRAINT "customer_tax_profile_present"
  CHECK (length(trim("tax_id")) > 0 AND length(trim("legal_name")) > 0);
