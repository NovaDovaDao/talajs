-- 0027_fiscal_environments: keep test and production tax documents apart
-- (docs/design/dte.md, "Test and production"). A new final status for test documents that still
-- waited when the account changed to production, no default for a document's environment, and a
-- correction of old records. Generated from prisma/schema.prisma, plus a constraint and a backfill
-- at the end. Apply it before you deploy the release that uses it: nothing writes CLOSED until then.

-- AlterEnum
ALTER TYPE "tala"."fiscal_status" ADD VALUE 'CLOSED';

-- AlterTable: code that creates a document must say which environment it belongs to.
ALTER TABLE "tala"."fiscal_document" ALTER COLUMN "production" DROP DEFAULT;

-- A production document is a legal document: it is never closed. The cast to text is necessary:
-- Postgres doesn't permit a new enum value in the transaction that adds it.
ALTER TABLE "tala"."fiscal_document" ADD CONSTRAINT "fiscal_document_closed_is_test"
  CHECK ("production" = false OR "status"::text <> 'CLOSED');

-- Migration 0013 gave older documents the environment that the account had on that day, and a test
-- document sent again in production kept its old record. Documents of @talajs/dte-sv say which
-- environment they were made and signed for: "00" is test, "01" is production. Others stay as they
-- are.
UPDATE "tala"."fiscal_document"
SET "production" = ("document" #>> '{identificacion,ambiente}') = '01'
WHERE "kind" LIKE 'sv:%'
  AND "document" #>> '{identificacion,ambiente}' IN ('00', '01')
  AND "production" <> (("document" #>> '{identificacion,ambiente}') = '01');
