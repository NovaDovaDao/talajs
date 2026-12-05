# @talajs/dte-sv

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
