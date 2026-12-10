-- Low stock: a level to reorder at. Pins: items first in the register's Popular row at a store.

-- AlterTable
ALTER TABLE "tala"."stock_level" ADD COLUMN     "reorder_at" INTEGER;

-- AlterTable
ALTER TABLE "tala"."store_item" ADD COLUMN     "pinned" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "tala"."stock_level"
  ADD CONSTRAINT "stock_level_reorder_at_check" CHECK ("reorder_at" IS NULL OR "reorder_at" >= 0);
