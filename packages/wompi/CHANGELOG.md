# @talajs/wompi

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
