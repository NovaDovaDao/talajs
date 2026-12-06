# @talajs/dte-sv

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
