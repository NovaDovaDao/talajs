-- Item images: one row per picture. The original lives in the deployment's image storage under
-- "key"; sizes are made on request.

-- CreateTable
CREATE TABLE "tala"."item_image" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "alt" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_image_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_image_position_range" CHECK ("position" >= 0 AND "position" <= 1000),
    CONSTRAINT "item_image_size_positive" CHECK ("width" > 0 AND "height" > 0 AND "bytes" > 0),
    CONSTRAINT "item_image_content_type" CHECK ("content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif')),
    CONSTRAINT "item_image_alt_length" CHECK ("alt" IS NULL OR char_length("alt") <= 300)
);

-- CreateIndex
CREATE INDEX "item_image_tenant_id_item_id_position_idx" ON "tala"."item_image"("tenant_id", "item_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "item_image_tenant_id_id_key" ON "tala"."item_image"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."item_image" ADD CONSTRAINT "item_image_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "tala"."item"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
