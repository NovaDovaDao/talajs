-- Languages for online ordering (docs/design/shop-i18n.md): the customer's language on an online
-- order and on a sign-in code, so emails and pages sent later use it. Add-only.

-- AlterTable
ALTER TABLE "tala"."customer_sign_in" ADD COLUMN     "locale" TEXT;

-- AlterTable
ALTER TABLE "tala"."order" ADD COLUMN     "locale" TEXT;

-- A BCP 47 tag (validated by the API); bounded here so nothing longer is ever stored.
ALTER TABLE "tala"."customer_sign_in"
  ADD CONSTRAINT "customer_sign_in_locale_length" CHECK ("locale" IS NULL OR char_length("locale") BETWEEN 2 AND 35);
ALTER TABLE "tala"."order"
  ADD CONSTRAINT "order_locale_length" CHECK ("locale" IS NULL OR char_length("locale") BETWEEN 2 AND 35);
