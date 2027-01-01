# @talajs/dte-sv

## 0.23.0

### Minor Changes

- 71b718d: Test and production tax documents stay apart. A document belongs to the environment it was issued in, and Tala sends, changes and exports it only when the account is in that environment.
  
  **Run `tala-db migrate`** (migration `0027`), then deploy, and only then change an account to production.
  
  - **Exports** for tax returns contain only documents of the account's current environment. Before, a month could mix test and production sales.
  - **Changing to production** closes the test documents that still wait to be sent: they stay in the history and are never sent. The admin says how many before you save. Accounts that are already in production get theirs closed by the next `sweepFiscal`.
  - **Changing back to test** is refused while production documents wait, and only happens when the request says `production: false`. A `PUT /fiscal` without `production` now keeps the account's environment; before, it put the account back in test.
  - **Numbers:** each environment has its own. Production numbers continue where they are. A business that has only tested starts production at 1. If an account changed to production before this release and has no production document yet, its first number continues after the test numbers; to start at 1, change it to test and back.
  - **Refunding a production sale while the account is in test** makes a review item instead of sending anything.
  - **Changing to test in the middle of a reissue**, when the replacement is accepted but Tala has no confirmation that the original was invalidated, makes a review item (reason `original_still_valid`), and the reissue's error says the same. Look up the original at the tax authority, then invalidate it once the account is back in production: the order's history in the admin has the button. That closes the item. The item also says what to do if the authority already invalidated it.
  - **Invalidating a replaced document by hand** now gives the tax authority the reason `error` and names the accepted replacement, as a reissue does. Before, it said `rescinded`, as if the sale was undone. Documents without an accepted replacement still say `rescinded`.
  - **API additions:** `production` on tax documents; `waitingTestDocuments` and, in the answer of `PUT /fiscal`, `closedTestDocuments` on the account; and a new document status, `CLOSED`. If your client has a closed list of statuses, add it.
  - The mock of Hacienda in `@talajs/dte-sv` now rejects documents made for the other environment, as Hacienda does.
  
  **To go back to 0.22** after documents were closed, first give those rows another status: 0.22 can't read `CLOSED`. Don't use one that is sent again (`PENDING`, `MANUAL`, `CONTINGENCY`); `VOIDED` is safe for test documents.
  
  **If you wrote your own fiscal adapter:** the migration corrects the recorded environment of `@talajs/dte-sv` documents only. Documents of other adapters issued before 0.8 got the environment their account had when migration `0013` ran. Check `fiscal_document.production` on those before you export or change the account to production: a production document recorded as test could let production numbers start again. Sequence keys can't start with `@test/`.

### Patch Changes

- Updated dependencies [71b718d]
  - @talajs/api@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [d5804ff]
  - @talajs/api@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [68f720b]
- Updated dependencies [a4676b3]
  - @talajs/api@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [c82d238]
  - @talajs/api@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [4826eac]
  - @talajs/api@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [38d2155]
  - @talajs/api@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies [59fb712]
  - @talajs/api@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies [f903b67]
  - @talajs/api@0.16.0

## 0.15.1

### Patch Changes

- Updated dependencies [40f750c]
  - @talajs/api@0.15.1

## 0.15.0

### Patch Changes

- @talajs/api@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [113a705]
  - @talajs/api@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [2566aff]
- Updated dependencies [2566aff]
  - @talajs/api@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [abf9ae1]
  - @talajs/api@0.12.0

## 0.11.0

### Patch Changes

- Updated dependencies [086e8da]
  - @talajs/api@0.11.0

## 0.10.0

### Patch Changes

- Updated dependencies [31a2c08]
- Updated dependencies [c0a1e55]
- Updated dependencies [677a707]
- Updated dependencies [119b93f]
- Updated dependencies [bcfd213]
  - @talajs/api@0.10.0

## 0.9.0

### Minor Changes

- 6e6e9dc: Promotions, starting with rewards for paying a certain way: for example, a free espresso with any order paid in full with USDC. **Run `tala-db migrate`** (migration `0014`).
  
  - Admin → Promotions: choose the payment module, the free item, and optionally a minimum spend and dates. The register's checkout dialog shows the reward and the reduced balance before the QR code.
  - The reward applies when one payment covers the whole balance that way, and comes off if the payment is canceled, fails or expires. An item already in the cart becomes free (extras are still charged); otherwise it's added.
  - Discounts are recorded per order line (`order.discounts`, `line.discountMinor`) and tax is on the discounted amount. `priceOrder` takes a per-line `discountMinor`.
  - New endpoints: `/promotions` and `POST /orders/{id}/payment-preview`.
  - `@talajs/dte-sv`: line discounts as `montoDescu` (the price before the discount in `precioUni`), and in `totalDescu`; the PDF shows them.

### Patch Changes

- Updated dependencies [50e95c6]
- Updated dependencies [7db2e86]
- Updated dependencies [6e6e9dc]
  - @talajs/api@0.9.0

## 0.8.1

### Patch Changes

- @talajs/api@0.8.1

## 0.8.0

### Minor Changes

- ff2c89d: Credit and debit notes.
  
  - **`POST /fiscal-documents/{id}/adjust`** (managers): a credit note (part of a sale refunded, a price lowered) or a debit note (a price raised) on an accepted document, sent like any other document (retries, contingency, manual transmission). A **partial refund** now gets a credit note on its own where the document takes one; otherwise it still goes to the review queue.
  - Adapters declare `adjustmentKinds`, the invoice kinds they `adjust` (`adjustable`), and implement `adjust`. Documents report `adjustable`; notes never stand for the order on receipts or in the orders list.
  - **`@talajs/dte-sv`**: notas de crédito (05, schema fe-nc-v4) and débito (06, fe-nd-v4) on comprobantes de crédito fiscal, linked to the invoice, and listed in the F-07 annex 1.
  - **Admin**: "Credit or debit note" on an accepted tax-credit invoice.
- 817dcd8: Monthly F-07 sales books for El Salvador.
  
  - **`@talajs/dte-sv` exports** (`GET /fiscal/exports/{id}?month=YYYY-MM`), in the layout of Hacienda's *Manual de usuario para carga de archivo de los anexos de la declaración F-07* (v14): no header, `;`, CRLF, Windows-1252.
    - `ventas-contribuyentes` (annex 1): one line per tax-credit invoice, the buyer's NRC, control number and generation code without dashes, the stamp as series.
    - `ventas-consumidor-final` (annex 2): one line per day of invoices, with the first and last generation codes.
    - `documentos-anulados`: the month's invalidated documents (detail type `D`).
    Invalidated documents stay out of annexes 1 and 2. The Renta codes (columns R/S and U/V) come from new account settings (default 1, gravada; 3, actividades comerciales).
  - Fiscal exports receive the account and may return bytes (`FiscalExport.run(documents, month, account)`).
  - The admin downloads exports as files, keeping their encoding.
- 3a37d76: Tax documents: manual transmission and the authority's test stage.
  
  - **Manual transmission** (`PUT /fiscal` with `transmission: "manual"`): documents are built, numbered and signed as usual, then wait (new status `MANUAL`) for someone to send them to the authority by hand. Download one document's files (`GET /fiscal-documents/{id}/download`, a zip or one `file`) or everything waiting (`GET /fiscal-documents/download`, a folder per document), then record the answer (`POST /fiscal-documents/{id}/result`: the authority's response as JSON, a stamp, or a rejection with reasons, which goes to the review queue). Invalidations wait the same way; recording one accepted invalidates its document, and an accepted replacement invalidates the original. Switching back to automatic sends whatever is still waiting.
  - **Test-stage progress** on `GET /fiscal` (`testProgress`) while the account is in test: accepted documents per kind against what the authority requires (adapters' `testRequirements`).
  - **Simulated outage** (`POST /fiscal/outage`, test environment only): the authority is treated as down for some minutes, so documents go into contingency and are then reported and sent as in a real outage. `POST /fiscal/sweep` sends what's due now.
  - `GET /fiscal-documents?relatedId=` lists events about documents. Adapters implement `sign`, and may add `downloads`, `parseResponse` and `testRequirements`.
  - **`@talajs/dte-sv`**: the files to send by hand (the DTE JSON, signed with `firmaElectronica`, and the body for Hacienda's API), reading Hacienda's pasted answer, and the test minimums: 90 facturas, 75 comprobantes de crédito fiscal, 5 invalidations and 5 contingency events.
  - **Admin → Tax documents**: Sending (automatic or by hand), test-stage progress with "Ready to request production", outage controls, a "To send" list with Download and Record result. The order's document shows its history.
  - Run `tala-db migrate` for migration `0013` (add-only: a status value, two account columns, a document column).
- c765f24: Tax documents with emailed receipts.
  
  - **Emails can carry attachments** (`EmailMessage.attachments`; the Resend mailer sends them). Fiscal adapters may give files for a receipt (`attachments`); the queue consumer attaches them once the document is accepted or issued in contingency.
  - **`@talajs/dte-sv`** attaches the *representación gráfica* (a one-page PDF with the QR code, control number, generation code and stamp, built in the Worker) and the DTE as JSON, signed and stamped. `representation()` is exported for printing elsewhere.
  - The README documents business invoices at the register, notes, monthly reports and the test stage.

### Patch Changes

- Updated dependencies [ff2c89d]
- Updated dependencies [817dcd8]
- Updated dependencies [3a37d76]
- Updated dependencies [c765f24]
  - @talajs/api@0.8.0

## 0.7.0

### Patch Changes

- 9fffe46: Order lists sorted by time, and adapters that share the app's API.
  
  - **Fix: "newest first" order lists were out of order** when registers made random (v4) ids, as the web register did. `GET /orders` and a customer's order history now sort by when each order was opened (the id breaks ties), and page with an opaque cursor (`nextCursor` is no longer an id). An order's lines, payments and refunds are listed in the order they happened.
  - **Order, line, payment and refund ids from clients must be UUIDv7** (time-ordered; `uuidv7()` in `@talajs/contracts`). Others are refused with 400. The register and admin now make v7 ids.
  - **`@talajs/usdc`, `@talajs/wompi` and `@talajs/dte-sv` peer-depend on `@talajs/api`** instead of bundling their own: install them next to it. Apps no longer need an override to make `@talajs/dte-sv` use their API.
  - Releases check that every published package is at the same version and that internal ranges include it.
  - Run `tala-db migrate` for migration `0011` (add-only: two indexes on `order`).
- Updated dependencies [9fffe46]
- Updated dependencies [785dca2]
  - @talajs/api@0.7.0

## 0.6.0

### Minor Changes

- 00d556d: Tax documents (electronic invoices), and El Salvador's DTE.
  
  - **Fiscal adapters** (`fiscal` in `createTalaApp`, `createTalaConsumer` and the new `sweepFiscal`): every completed sale gets an official document from the business's tax authority. It's built in the sale's transaction with a number that never repeats, and sent in the background. Rejections go to the review queue and can be sent again (`/fiscal-documents/{id}/resend`); when the authority can't be reached, documents are issued in contingency and reported and sent once it answers; accepted ones can be reissued and invalidated, and a full refund invalidates its document.
  - **The business's account** at `/fiscal` (owners; secrets encrypted with `encryptionKey`, never returned) with a connection check and exports (`/fiscal/exports/{id}?month=`).
  - **Business invoices:** customers' tax details at `/tax-profiles`; `POST /orders/{id}/complete` takes `taxProfileId`.
  - **Settings for the adapter** on stores, registers and payment types (`fiscal`), checked by it.
  - **Orders** carry their current document (`fiscal`) and `taxProfileId`; emailed receipts show it with a link to the authority's lookup. New review kind `FISCAL`, error codes `fiscal_error` and `fiscal_unavailable`.
  - **`@talajs/dte-sv`** (new): El Salvador's Ministerio de Hacienda. Consumer invoices (01) and tax-credit invoices (03), invalidation and contingency events, signed in the Worker with the business's certificate (RS512), Hacienda's retry policy, and a `mock` mode.
  - Run `tala-db migrate` for migration `0010`.

### Patch Changes

- Updated dependencies [00d556d]
- Updated dependencies [4c2c43a]
- Updated dependencies [618f2d7]
  - @talajs/api@0.6.0
