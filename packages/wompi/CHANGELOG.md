# @talajs/wompi

## 0.23.0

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

### Patch Changes

- Updated dependencies [50e95c6]
- Updated dependencies [7db2e86]
- Updated dependencies [6e6e9dc]
  - @talajs/api@0.9.0

## 0.8.1

### Patch Changes

- @talajs/api@0.8.1

## 0.8.0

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

### Patch Changes

- Updated dependencies [00d556d]
- Updated dependencies [4c2c43a]
- Updated dependencies [618f2d7]
  - @talajs/api@0.6.0

## 0.5.0

### Minor Changes

- 133a8cd: Wompi (El Salvador), and payment modules whose payment page the provider hosts.
  
  - **`@talajs/wompi`** (new): card payments on a Wompi payment link. The register shows a QR code; the customer pays by card on Wompi's page; Tala settles it from Wompi's signed webhook or by asking Wompi while the register waits. Each business connects its own App ID and API Secret under Payments (stored encrypted). Unpaid links are deactivated at expiry or cancel; a payment that arrives after a cancel goes to the review queue. A mock mode tries it without a Wompi account.
  - **Payment adapters** can now host the payment page themselves: `checkout.start` may return the provider's id, `checkout.check` asks the provider, `checkout.cancel` closes it there, `webhook` receives notifications at `POST /v1/webhooks/{provider}`, and `submit` and `refund` are optional (without `refund`, refunds are made at the provider and recorded in Tala). `ChargeRequest` gains `description`, `ChargeResult` gains `reference`.
  - **Registers** poll `POST /orders/{id}/payments/{paymentId}/check`; managers can `confirm-by-hand` a payment whose confirmation never arrived, recorded as an external payment and logged (`payment.confirmed_by_hand`).
  - **`sweepCheckouts(db, { payments, encryptionKey })`**: pass the adapters so providers are asked before a checkout expires, and their pages are closed.
  - **Payment modules** report `checkoutHint` and `refundsAtProvider`; the register's QR dialog and the refund dialog use them.

### Patch Changes

- Updated dependencies [18dc85a]
- Updated dependencies [133a8cd]
  - @talajs/api@0.5.0
