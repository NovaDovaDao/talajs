# Proposal: a page where customers download their tax document

Ticket: BAD-64. Builds after BAD-63 (`separate-tax-environments`).

## Why

A customer who gives no email cannot get the files of the tax document. The QR code on the receipt
opens the lookup page of Hacienda, which does not give the files. Hacienda's rule 11 permits a secure
download page with a link or a QR code for this case. A business that does not deliver the document can
get a penalty.

## What Changes

- **A private link for each sale that has a tax document.** It contains a random value of 128 bits. It
  has no end date and needs no sign-in.
- **A small page behind the link.** It shows the state of the document, and gives the PDF and the JSON
  file with the signature and the stamp. It is in Spanish and English and has no script.
- **The receipt at the register** shows a second QR code, for this page. It also shows the data that
  Hacienda requires with such a link: the issuer, its NIT, and the type of transmission.
- **A "New link" action for managers** on the order page. It cancels the old link. It also makes the
  first link for a sale that is older than this release.

## Capabilities

### New Capabilities

- `customer-document-page`: the private link of a sale, the page and files behind it, its privacy
  rules, and the QR code on the receipt.

### Modified Capabilities

None.

## Impact

- **`@talajs/db`:** migration `0028_document_page.sql` adds one column. Operators run `tala-db migrate`
  before they deploy.
- **`@talajs/contracts`:** `documentPage` on `Order`, one audit action, and the texts of the page.
- **`@talajs/api`:** public routes at `/v1/public/documents`, one route for managers, one option
  (`documents.url`), and one optional field on `FiscalAdapter`.
- **`@talajs/dte-sv`:** more lines on the receipt.
- **`@talajs/register`, `@talajs/admin`:** the receipt, and the order page.
- **Example worker:** one option. No new route is necessary.
- **No change:** the sending of documents, the sale path offline, emails, the MCP server.
