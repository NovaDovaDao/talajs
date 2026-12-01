-- 0006_staff: staff profiles (register PINs move here from memberships), pay rate history,
-- clock events, shifts and timecards; pay period and business-day settings; orders attributed
-- to staff.
-- Generated from prisma/schema.prisma with `prisma migrate diff`, plus hand-written data and
-- constraints at the end.

-- CreateEnum
CREATE TYPE "tala"."pay_period" AS ENUM ('WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY');

-- CreateEnum
CREATE TYPE "tala"."clock_event_kind" AS ENUM ('CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT');

-- CreateEnum
CREATE TYPE "tala"."clock_event_source" AS ENUM ('REGISTER', 'WEB', 'CORRECTION');

-- CreateEnum
CREATE TYPE "tala"."timecard_status" AS ENUM ('APPROVED', 'REOPENED');

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "staff_profile_id" UUID;

-- AlterTable
ALTER TABLE "tala"."store" ADD COLUMN     "day_cutoff_minutes" SMALLINT NOT NULL DEFAULT 240;

-- AlterTable
ALTER TABLE "tala"."tenant" ADD COLUMN     "managers_see_pay" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "max_shift_hours" SMALLINT NOT NULL DEFAULT 16,
ADD COLUMN     "pay_period" "tala"."pay_period" NOT NULL DEFAULT 'WEEKLY',
ADD COLUMN     "pay_period_anchor" DATE NOT NULL DEFAULT '2026-01-05'::date;

-- CreateTable
CREATE TABLE "tala"."staff_profile" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "store_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "membership_id" UUID,
    "pin_digest" TEXT,
    "pin_set_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."staff_pay_rate" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_profile_id" UUID NOT NULL,
    "rate_minor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_pay_rate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."clock_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_profile_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "terminal_id" UUID,
    "kind" "tala"."clock_event_kind" NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" "tala"."clock_event_source" NOT NULL,
    "corrects_id" UUID,
    "voids" BOOLEAN NOT NULL DEFAULT false,
    "actor" TEXT NOT NULL,
    "reason" TEXT,

    CONSTRAINT "clock_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."shift" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_profile_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "end_at" TIMESTAMPTZ(3),
    "break_minutes" INTEGER NOT NULL DEFAULT 0,
    "worked_minutes" INTEGER NOT NULL DEFAULT 0,
    "business_day" DATE NOT NULL,
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "breaks" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "shift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tala"."timecard" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_profile_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" "tala"."timecard_status" NOT NULL,
    "approved_at" TIMESTAMPTZ(3),
    "approved_by" TEXT,
    "worked_minutes" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "timecard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_membership_id_key" ON "tala"."staff_profile"("membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_id_key" ON "tala"."staff_profile"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_membership_id_key" ON "tala"."staff_profile"("tenant_id", "membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_pay_rate_tenant_id_id_key" ON "tala"."staff_pay_rate"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_pay_rate_tenant_id_staff_profile_id_effective_from_key" ON "tala"."staff_pay_rate"("tenant_id", "staff_profile_id", "effective_from");

-- CreateIndex
CREATE INDEX "clock_event_tenant_id_staff_profile_id_at_idx" ON "tala"."clock_event"("tenant_id", "staff_profile_id", "at");

-- CreateIndex
CREATE INDEX "clock_event_tenant_id_corrects_id_idx" ON "tala"."clock_event"("tenant_id", "corrects_id");

-- CreateIndex
CREATE UNIQUE INDEX "clock_event_tenant_id_id_key" ON "tala"."clock_event"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "shift_tenant_id_staff_profile_id_business_day_idx" ON "tala"."shift"("tenant_id", "staff_profile_id", "business_day");

-- CreateIndex
CREATE INDEX "shift_tenant_id_store_id_business_day_idx" ON "tala"."shift"("tenant_id", "store_id", "business_day");

-- CreateIndex
CREATE UNIQUE INDEX "shift_tenant_id_id_key" ON "tala"."shift"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "timecard_tenant_id_id_key" ON "tala"."timecard"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "timecard_tenant_id_staff_profile_id_period_start_key" ON "tala"."timecard"("tenant_id", "staff_profile_id", "period_start");

-- AddForeignKey
ALTER TABLE "tala"."order" ADD CONSTRAINT "order_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "tala"."staff_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "tala"."membership"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."staff_pay_rate" ADD CONSTRAINT "staff_pay_rate_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."staff_pay_rate" ADD CONSTRAINT "staff_pay_rate_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "tala"."staff_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."clock_event" ADD CONSTRAINT "clock_event_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."clock_event" ADD CONSTRAINT "clock_event_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "tala"."staff_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."clock_event" ADD CONSTRAINT "clock_event_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "tala"."store"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."clock_event" ADD CONSTRAINT "clock_event_tenant_id_terminal_id_fkey" FOREIGN KEY ("tenant_id", "terminal_id") REFERENCES "tala"."terminal"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."shift" ADD CONSTRAINT "shift_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."shift" ADD CONSTRAINT "shift_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "tala"."staff_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."shift" ADD CONSTRAINT "shift_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "tala"."store"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."timecard" ADD CONSTRAINT "timecard_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tala"."tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tala"."timecard" ADD CONSTRAINT "timecard_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "tala"."staff_profile"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Tala: data and constraints not expressible in schema.prisma ───────────────

ALTER TABLE "tala"."staff_pay_rate" ADD CONSTRAINT "staff_pay_rate_nonneg" CHECK ("rate_minor" >= 0);
ALTER TABLE "tala"."staff_pay_rate" ADD CONSTRAINT "staff_pay_rate_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "tala"."tenant" ADD CONSTRAINT "tenant_max_shift_hours_range" CHECK ("max_shift_hours" BETWEEN 1 AND 48);
ALTER TABLE "tala"."store" ADD CONSTRAINT "store_day_cutoff_range" CHECK ("day_cutoff_minutes" BETWEEN 0 AND 1439);
-- A correction that voids must name the event it voids.
ALTER TABLE "tala"."clock_event" ADD CONSTRAINT "clock_event_voids_corrects" CHECK (NOT "voids" OR "corrects_id" IS NOT NULL);

-- Register PINs move from memberships to staff profiles (unique per business). Every member who
-- had a PIN gets a staff profile linked to them, for the stores they can use. The PIN itself
-- can't move (its salt was the membership id), so it must be set again.
INSERT INTO "tala"."staff_profile" ("id", "tenant_id", "display_name", "store_ids", "membership_id", "created_at", "updated_at")
SELECT m."id", m."tenant_id",
       COALESCE(m."display_name", m."email", 'Staff'),
       CASE WHEN cardinality(m."store_ids") > 0 THEN m."store_ids"
            ELSE ARRAY(SELECT s."id" FROM "tala"."store" s WHERE s."tenant_id" = m."tenant_id" AND s."archived_at" IS NULL)
       END,
       m."id", now(), now()
FROM "tala"."membership" m
WHERE m."pin_digest" IS NOT NULL AND m."revoked_at" IS NULL;

-- Registers learn about staff through the sync feed's "staff" entity, which now carries staff
-- profiles. Announce the new ones, and retire the old member-based entries.
INSERT INTO "tala"."change_log" ("tenant_id", "entity", "entity_id", "op")
SELECT "tenant_id", 'staff', "id", 'upsert' FROM "tala"."staff_profile";

ALTER TABLE "tala"."membership" DROP COLUMN "pin_digest", DROP COLUMN "pin_set_at";
