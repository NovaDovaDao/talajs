-- Loyalty points (docs/design/loyalty.md): a program per business, a points ledger per customer,
-- who referred whom, and points spent as an order discount. Rules after Deloco's LoyaltyFacet.

-- CreateEnum
CREATE TYPE "tala"."loyalty_entry_kind" AS ENUM ('EARN', 'WELCOME', 'REFERRAL', 'REDEEM', 'RETURN', 'CLAWBACK', 'ADJUST');

-- AlterEnum
ALTER TYPE "tala"."discount_source" ADD VALUE 'LOYALTY';

-- AlterTable
ALTER TABLE "tala"."customer" ADD COLUMN     "referred_by_id" UUID,
    ADD CONSTRAINT "customer_not_self_referred" CHECK ("referred_by_id" IS NULL OR "referred_by_id" <> "id");

-- CreateTable
CREATE TABLE "tala"."loyalty_program" (
    "tenant_id" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "points_per_unit" INTEGER NOT NULL DEFAULT 10,
    "redemption_rate" INTEGER NOT NULL DEFAULT 200,
    "minimum_spend_minor" INTEGER NOT NULL DEFAULT 0,
    "max_points_per_order" INTEGER NOT NULL DEFAULT 0,
    "referrer_bounty" INTEGER NOT NULL DEFAULT 0,
    "referee_welcome" INTEGER NOT NULL DEFAULT 0,
    "tiers" JSONB NOT NULL DEFAULT '[{"minOrders": 3, "multiplierBps": 11000}, {"minOrders": 10, "multiplierBps": 12500}]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "loyalty_program_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "loyalty_program_rates_positive" CHECK ("points_per_unit" > 0 AND "redemption_rate" > 0),
    CONSTRAINT "loyalty_program_amounts_non_negative" CHECK ("minimum_spend_minor" >= 0 AND "max_points_per_order" >= 0 AND "referrer_bounty" >= 0 AND "referee_welcome" >= 0),
    CONSTRAINT "loyalty_program_tiers_array" CHECK (jsonb_typeof("tiers") = 'array')
);

-- CreateTable
CREATE TABLE "tala"."loyalty_entry" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" "tala"."loyalty_entry_kind" NOT NULL,
    "points" INTEGER NOT NULL,
    "order_id" UUID,
    "discount_id" UUID,
    "spend_minor" INTEGER,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_entry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_entry_points_nonzero" CHECK ("points" <> 0),
    -- Earning is positive, spending and taking back negative; adjustments either way.
    CONSTRAINT "loyalty_entry_points_sign" CHECK (
        ("kind" IN ('EARN', 'WELCOME', 'REFERRAL', 'RETURN') AND "points" > 0)
        OR ("kind" IN ('REDEEM', 'CLAWBACK') AND "points" < 0)
        OR "kind" = 'ADJUST'),
    CONSTRAINT "loyalty_entry_order_required" CHECK ("kind" = 'ADJUST' OR "order_id" IS NOT NULL),
    CONSTRAINT "loyalty_entry_discount_required" CHECK ("kind" NOT IN ('REDEEM', 'RETURN') OR "discount_id" IS NOT NULL),
    CONSTRAINT "loyalty_entry_adjust_note" CHECK ("kind" <> 'ADJUST' OR char_length("note") BETWEEN 1 AND 200),
    CONSTRAINT "loyalty_entry_spend_non_negative" CHECK ("spend_minor" IS NULL OR "spend_minor" >= 0)
);

-- CreateIndex
CREATE INDEX "loyalty_entry_tenant_id_customer_id_created_at_idx" ON "tala"."loyalty_entry"("tenant_id", "customer_id", "created_at");

-- CreateIndex
CREATE INDEX "loyalty_entry_tenant_id_order_id_idx" ON "tala"."loyalty_entry"("tenant_id", "order_id");

-- An order earns once, whatever retries and syncs do. Spending once per discount.
CREATE UNIQUE INDEX "loyalty_entry_earned_once" ON "tala"."loyalty_entry"("tenant_id", "order_id", "kind") WHERE "kind" IN ('EARN', 'WELCOME', 'REFERRAL');
CREATE UNIQUE INDEX "loyalty_entry_redeemed_once" ON "tala"."loyalty_entry"("tenant_id", "discount_id") WHERE "kind" = 'REDEEM';

-- CreateIndex
CREATE INDEX "customer_tenant_id_referred_by_id_idx" ON "tala"."customer"("tenant_id", "referred_by_id") WHERE "referred_by_id" IS NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_entry_tenant_id_id_key" ON "tala"."loyalty_entry"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."customer" ADD CONSTRAINT "customer_referred_by_fkey" FOREIGN KEY ("tenant_id", "referred_by_id") REFERENCES "tala"."customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."loyalty_program" ADD CONSTRAINT "loyalty_program_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."loyalty_entry" ADD CONSTRAINT "loyalty_entry_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."loyalty_entry" ADD CONSTRAINT "loyalty_entry_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "tala"."customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."loyalty_entry" ADD CONSTRAINT "loyalty_entry_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "tala"."order"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "tala"."loyalty_entry" ADD CONSTRAINT "loyalty_entry_tenant_id_discount_id_fkey" FOREIGN KEY ("tenant_id", "discount_id") REFERENCES "tala"."order_discount"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
