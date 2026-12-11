-- The kitchen screen is turned on per store. It shows only lines added since it was turned on,
-- so a store that never used it doesn't start with a backlog of every past sale.
ALTER TABLE "tala"."store" ADD COLUMN "kitchen_since" TIMESTAMPTZ(3);
