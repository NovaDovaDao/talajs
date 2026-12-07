---
"@talajs/contracts": minor
"@talajs/api": minor
"@talajs/admin": minor
"@talajs/dte-sv": minor
---

Credit and debit notes.

- **`POST /fiscal-documents/{id}/adjust`** (managers): a credit note (part of a sale refunded, a price lowered) or a debit note (a price raised) on an accepted document, sent like any other document (retries, contingency, manual transmission). A **partial refund** now gets a credit note on its own where the document takes one; otherwise it still goes to the review queue.
- Adapters declare `adjustmentKinds`, the invoice kinds they `adjust` (`adjustable`), and implement `adjust`. Documents report `adjustable`; notes never stand for the order on receipts or in the orders list.
- **`@talajs/dte-sv`**: notas de crédito (05, schema fe-nc-v4) and débito (06, fe-nd-v4) on comprobantes de crédito fiscal, linked to the invoice, and listed in the F-07 annex 1.
- **Admin**: "Credit or debit note" on an accepted tax-credit invoice.
