-- Kitchen and bar screen: lines marked made, and recent lines by time.
-- AlterTable
ALTER TABLE "tala"."order_line" ADD COLUMN     "prepared_at" TIMESTAMPTZ(3),
ADD COLUMN     "prepared_by" TEXT;

-- CreateIndex
CREATE INDEX "order_line_tenant_id_added_at_idx" ON "tala"."order_line"("tenant_id", "added_at");

ALTER TABLE "tala"."order_line" ADD CONSTRAINT "order_line_prepared_by_check"
  CHECK ((prepared_at IS NULL) = (prepared_by IS NULL));
