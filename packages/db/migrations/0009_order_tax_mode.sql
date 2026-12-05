-- 0009_order_tax_mode: orders remember whether their prices include tax, as their store was set
-- when they opened, so changing the setting never reprices an open order.

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "prices_include_tax" BOOLEAN NOT NULL DEFAULT false;

UPDATE "tala"."order" o SET "prices_include_tax" = s."prices_include_tax"
FROM "tala"."store" s WHERE s."id" = o."store_id" AND s."tenant_id" = o."tenant_id";
