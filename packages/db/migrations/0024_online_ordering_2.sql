-- Online ordering, release 2 (docs/design/online-ordering-2.md): each channel's branding and
-- website, ordering days ahead and tips per store, and shop customers signing in with an emailed
-- code. Codes and session tokens are kept only as SHA-256 hashes.

-- AlterTable
ALTER TABLE "tala"."channel" ADD COLUMN     "display_name" TEXT,
ADD COLUMN     "logo_url" TEXT,
ADD COLUMN     "site_url" TEXT,
ADD COLUMN     "theme" JSONB NOT NULL DEFAULT '{}',
ADD CONSTRAINT "channel_branding" CHECK (
    jsonb_typeof("theme") = 'object'
    AND ("display_name" IS NULL OR char_length("display_name") BETWEEN 1 AND 100)
    AND ("logo_url" IS NULL OR ("logo_url" ~ '^https://' AND char_length("logo_url") <= 2000))
    AND ("site_url" IS NULL OR ("site_url" ~ '^https?://' AND char_length("site_url") <= 2000)));

-- AlterTable
ALTER TABLE "tala"."store" ADD COLUMN     "online_days_ahead" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN     "online_tip_percents" SMALLINT[] NOT NULL DEFAULT ARRAY[]::SMALLINT[],
ADD CONSTRAINT "store_online_days_ahead" CHECK ("online_days_ahead" BETWEEN 0 AND 14),
ADD CONSTRAINT "store_online_tip_percents" CHECK (
    cardinality("online_tip_percents") <= 3
    AND 0 < ALL ("online_tip_percents") AND 100 >= ALL ("online_tip_percents"));

-- CreateTable
CREATE TABLE "tala"."customer_sign_in" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_sign_in_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_sign_in_email_lower" CHECK ("email" = lower("email") AND char_length("email") <= 320)
);

-- CreateTable
CREATE TABLE "tala"."customer_session" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_used_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_session_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_sign_in_tenant_id_email_created_at_idx" ON "tala"."customer_sign_in"("tenant_id", "email", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "customer_sign_in_tenant_id_id_key" ON "tala"."customer_sign_in"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_session_token_hash_key" ON "tala"."customer_session"("token_hash");

-- CreateIndex
CREATE INDEX "customer_session_tenant_id_customer_id_idx" ON "tala"."customer_session"("tenant_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_session_tenant_id_id_key" ON "tala"."customer_session"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tala"."customer_sign_in" ADD CONSTRAINT "customer_sign_in_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_sign_in" ADD CONSTRAINT "customer_sign_in_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "tala"."channel"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_session" ADD CONSTRAINT "customer_session_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_session" ADD CONSTRAINT "customer_session_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "tala"."customer"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."customer_session" ADD CONSTRAINT "customer_session_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "tala"."channel"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

