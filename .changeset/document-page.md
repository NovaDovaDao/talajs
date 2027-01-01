---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/dte-sv": minor
"@talajs/admin": minor
---
Customers can download the tax document of a sale without giving an email. The receipt shows a QR code for a private page with the PDF and the JSON.

**Run `tala-db migrate`** (migration `0028`) before you deploy.

- **The page:** each sale that gets a tax document gets its own link, with no sign-in and no end date. The page says the state of the document, in Spanish or English, and gives the files once the tax authority stamped it. It doesn't show the customer, the items or the amounts.
- **Set its address:** `createTalaApp({ documents: { url } })`. It goes on receipts, so choose one permanent HTTPS address outside Cloudflare Access. Without it, links use the host of the request and this API's `/v1/public/documents`. The README of `@talajs/api` also says which log settings to look at.
- **The receipt at the register** shows two codes, each with its caption: first the customer's page, then the tax authority's lookup.
- **New receipt lines** in `@talajs/dte-sv`: the issuer, its NIT, the model and the type of transmission. They're also in the emailed receipt and on the order page. The stamp says "Pendiente" until Hacienda answers.
- **New link:** on the order page, a manager can replace a link that the wrong person has; the old one stops at once. Sales from before this release have no link until a manager creates it there.
- **API additions:** `documentPage` on an order (not in lists), `POST /orders/{id}/document-link`, and the audit action `order.document_link_replaced`. If your client has a closed list of audit actions, add it.
- **If you wrote your own fiscal adapter:** set `language` for the page and the receipt. `attachments` must now work without secrets, and the lines of `receipt` are public, so they can't name the customer.
