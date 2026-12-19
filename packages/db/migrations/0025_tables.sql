-- Tables, checks and tab hand-offs (docs/design/tables.md): each store's floor sections and
-- tables (optionally placed on a small grid), the table a tab is at, and tabs merged into others.

-- CreateEnum
CREATE TYPE "tala"."floor_table_kind" AS ENUM ('TABLE', 'BOOTH', 'SEAT');

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "merged_into_id" UUID,
ADD COLUMN     "table_id" UUID,
ADD CONSTRAINT "order_merged_voided" CHECK ("merged_into_id" IS NULL OR ("status" = 'VOIDED' AND "merged_into_id" <> "id"));

-- CreateTable
CREATE TABLE "tala"."floor_section" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "floor_section_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "floor_section_name_length" CHECK (char_length("name") BETWEEN 1 AND 60)
);

-- CreateTable
CREATE TABLE "tala"."floor_table" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "tala"."floor_table_kind" NOT NULL DEFAULT 'TABLE',
    "seats" SMALLINT NOT NULL DEFAULT 2,
    "position" INTEGER NOT NULL DEFAULT 0,
    "grid_row" SMALLINT,
    "grid_col" SMALLINT,
    "grid_w" SMALLINT NOT NULL DEFAULT 1,
    "grid_h" SMALLINT NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "floor_table_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "floor_table_name_length" CHECK (char_length("name") BETWEEN 1 AND 40),
    CONSTRAINT "floor_table_seats" CHECK ("seats" BETWEEN 1 AND 50),
    -- A spot on the section's grid is all or nothing.
    CONSTRAINT "floor_table_grid" CHECK (
        (("grid_row" IS NULL) = ("grid_col" IS NULL))
        AND ("grid_row" IS NULL OR ("grid_row" BETWEEN 1 AND 24 AND "grid_col" BETWEEN 1 AND 24))
        AND "grid_w" BETWEEN 1 AND 6 AND "grid_h" BETWEEN 1 AND 6)
);

-- CreateIndex
CREATE UNIQUE INDEX "floor_section_tenant_id_id_key" ON "tala"."floor_section"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "floor_section_tenant_id_store_id_id_key" ON "tala"."floor_section"("tenant_id", "store_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "floor_section_tenant_id_store_id_name_key" ON "tala"."floor_section"("tenant_id", "store_id", "name");

-- CreateIndex
CREATE INDEX "floor_table_tenant_id_section_id_idx" ON "tala"."floor_table"("tenant_id", "section_id");

-- CreateIndex
CREATE UNIQUE INDEX "floor_table_tenant_id_id_key" ON "tala"."floor_table"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "floor_table_tenant_id_store_id_id_key" ON "tala"."floor_table"("tenant_id", "store_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "floor_table_tenant_id_store_id_name_key" ON "tala"."floor_table"("tenant_id", "store_id", "name");

-- The floor's open tabs, per table.
CREATE INDEX "order_open_table_idx" ON "tala"."order"("tenant_id", "table_id") WHERE "status" = 'OPEN' AND "table_id" IS NOT NULL;

-- AddForeignKey
ALTER TABLE "tala"."order" ADD CONSTRAINT "order_table_fkey" FOREIGN KEY ("tenant_id", "store_id", "table_id") REFERENCES "tala"."floor_table"("tenant_id", "store_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."order" ADD CONSTRAINT "order_merged_into_fkey" FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "tala"."order"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."floor_section" ADD CONSTRAINT "floor_section_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."floor_section" ADD CONSTRAINT "floor_section_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "tala"."store"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."floor_table" ADD CONSTRAINT "floor_table_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."floor_table" ADD CONSTRAINT "floor_table_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "tala"."store"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."floor_table" ADD CONSTRAINT "floor_table_tenant_id_store_id_section_id_fkey" FOREIGN KEY ("tenant_id", "store_id", "section_id") REFERENCES "tala"."floor_section"("tenant_id", "store_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

