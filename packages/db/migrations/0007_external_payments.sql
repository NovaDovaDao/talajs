-- 0007_external_payments: card payments taken on a terminal outside Tala are recorded with
-- provider 'external' and the terminal's reference (approval code, last digits), which can repeat.
ALTER TABLE "tala"."payment" ADD COLUMN "reference" TEXT;
