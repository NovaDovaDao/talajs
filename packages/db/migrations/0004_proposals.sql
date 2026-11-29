-- 0004_proposals: changes prepared by an assistant (MCP) that a person confirms, and the
-- per-business write-approval setting.
-- Generated from prisma/schema.prisma with `prisma migrate diff`.

-- CreateEnum
CREATE TYPE "tala"."write_approval" AS ENUM ('CHAT', 'ADMIN');

-- CreateEnum
CREATE TYPE "tala"."proposal_status" AS ENUM ('PENDING', 'APPROVED', 'APPLIED', 'DISCARDED', 'FAILED');

-- AlterTable
ALTER TABLE "tala"."tenant" ADD COLUMN     "write_approval" "tala"."write_approval" NOT NULL DEFAULT 'CHAT';

-- CreateTable
CREATE TABLE "tala"."proposal" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "client_id" TEXT,
    "operation" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID,
    "base_hash" TEXT,
    "change" JSONB NOT NULL,
    "diff" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "role" "tala"."member_role" NOT NULL,
    "status" "tala"."proposal_status" NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "error" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "approved_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "proposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "proposal_tenant_id_membership_id_created_at_idx" ON "tala"."proposal"("tenant_id", "membership_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "proposal_tenant_id_id_key" ON "tala"."proposal"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."proposal" ADD CONSTRAINT "proposal_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
