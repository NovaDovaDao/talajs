-- 0028_document_page: a private link for each sale that has a tax document (docs/design/dte.md).
-- The token of the page where the customer downloads it. Generated from prisma/schema.prisma.
-- Add-only, and no backfill: a sale from before this release gets its link when a manager asks for
-- one. Code of the release before ignores the column.

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "document_token" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "order_document_token_key" ON "tala"."order"("document_token");
