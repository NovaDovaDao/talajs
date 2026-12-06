-- 0011_order_time_indexes: add-only. Order lists are sorted by opening time (the id breaking
-- ties) instead of by id, since ids made by registers weren't always time-ordered. Two indexes
-- for that sort, across the business and per store. Generated from prisma/schema.prisma.

-- CreateIndex
CREATE INDEX "order_tenant_id_opened_at_id_idx" ON "tala"."order"("tenant_id", "opened_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "order_tenant_id_store_id_opened_at_id_idx" ON "tala"."order"("tenant_id", "store_id", "opened_at" DESC, "id" DESC);
