-- Online ordering (docs/design/online-ordering.md): channels with an allow list of items, each
-- store's online ordering settings, and online orders' pickup, payment window and contact.

-- CreateEnum
CREATE TYPE "tala"."order_fulfillment" AS ENUM ('AWAITING_PAYMENT', 'PAID', 'READY', 'PICKED_UP', 'CANCELED');

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "channel_id" UUID,
ADD COLUMN     "contact_email" TEXT,
ADD COLUMN     "contact_name" TEXT,
ADD COLUMN     "contact_phone" TEXT,
ADD COLUMN     "fulfillment" "tala"."order_fulfillment",
ADD COLUMN     "paid_at" TIMESTAMPTZ(3),
ADD COLUMN     "payment_due_at" TIMESTAMPTZ(3),
ADD COLUMN     "pickup_at" TIMESTAMPTZ(3),
ADD COLUMN     "ready_at" TIMESTAMPTZ(3),
ADD COLUMN     "reminded_at" TIMESTAMPTZ(3),
ADD COLUMN     "status_token" TEXT,
ADD COLUMN     "status_url" TEXT,
ADD CONSTRAINT "order_online_fields" CHECK (
    ("fulfillment" IS NULL) = ("channel_id" IS NULL)
    AND ("fulfillment" IS NULL OR ("contact_email" IS NOT NULL AND "status_token" IS NOT NULL AND "payment_due_at" IS NOT NULL))),
ADD CONSTRAINT "order_contact_lengths" CHECK (
    (contact_email IS NULL OR char_length(contact_email) <= 320)
    AND (contact_name IS NULL OR char_length(contact_name) <= 200)
    AND (contact_phone IS NULL OR char_length(contact_phone) <= 32));

-- AlterTable
ALTER TABLE "tala"."store" ADD COLUMN     "online_hours" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "online_orders" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "online_prep_minutes" SMALLINT NOT NULL DEFAULT 15,
ADD COLUMN     "online_slot_minutes" SMALLINT NOT NULL DEFAULT 15,
ADD CONSTRAINT "store_online_minutes" CHECK ("online_prep_minutes" BETWEEN 0 AND 240 AND "online_slot_minutes" BETWEEN 5 AND 120),
ADD CONSTRAINT "store_online_hours_array" CHECK (jsonb_typeof("online_hours") = 'array');

-- CreateTable
CREATE TABLE "tala"."channel" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "publishable_key" TEXT NOT NULL,
    "all_items" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "channel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "channel_name_length" CHECK (char_length("name") BETWEEN 1 AND 100),
    CONSTRAINT "channel_key_format" CHECK ("publishable_key" ~ '^pk_[A-Za-z0-9_-]{24,64}$')
);

-- CreateTable
CREATE TABLE "tala"."channel_item" (
    "tenant_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,

    CONSTRAINT "channel_item_pkey" PRIMARY KEY ("tenant_id","channel_id","item_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channel_publishable_key_key" ON "tala"."channel"("publishable_key");

-- CreateIndex
CREATE UNIQUE INDEX "channel_tenant_id_id_key" ON "tala"."channel"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "channel_item_tenant_id_item_id_idx" ON "tala"."channel_item"("tenant_id", "item_id");

-- The register's list of online orders waiting to be made, and the sweep of unpaid ones.
CREATE INDEX "order_online_idx" ON "tala"."order"("tenant_id", "store_id", "fulfillment") WHERE "fulfillment" IS NOT NULL;
CREATE INDEX "order_payment_due_idx" ON "tala"."order"("payment_due_at") WHERE "fulfillment" = 'AWAITING_PAYMENT';

-- CreateIndex
CREATE UNIQUE INDEX "order_status_token_key" ON "tala"."order"("status_token");

-- AddForeignKey
ALTER TABLE "tala"."order" ADD CONSTRAINT "order_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "tala"."channel"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."channel" ADD CONSTRAINT "channel_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."channel_item" ADD CONSTRAINT "channel_item_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."channel_item" ADD CONSTRAINT "channel_item_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "tala"."channel"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."channel_item" ADD CONSTRAINT "channel_item_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "tala"."item"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

