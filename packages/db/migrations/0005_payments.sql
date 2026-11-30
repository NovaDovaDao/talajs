-- 0005_payments: customer-completed payments (checkout token, expiry, payer), refund failure
-- reasons, and payment account settings and encrypted credentials.
-- Generated from prisma/schema.prisma with `prisma migrate diff`.

-- AlterTable
ALTER TABLE "tala"."payment" ADD COLUMN     "checkout_token" TEXT,
ADD COLUMN     "expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "payer" TEXT;

-- AlterTable
ALTER TABLE "tala"."payment_account" ADD COLUMN     "config" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "credentials" TEXT;

-- AlterTable
ALTER TABLE "tala"."refund" ADD COLUMN     "failure_reason" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "payment_checkout_token_key" ON "tala"."payment"("checkout_token");
