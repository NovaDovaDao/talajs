# @talajs/usdc

## 0.6.0

### Patch Changes

- Updated dependencies [00d556d]
- Updated dependencies [4c2c43a]
- Updated dependencies [618f2d7]
  - @talajs/api@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [18dc85a]
- Updated dependencies [133a8cd]
  - @talajs/api@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [1d4798f]
  - @talajs/api@0.4.0

## 0.3.0

### Minor Changes

- f10f4aa: Payments beyond cash: customer-completed payments, payment modules, and USDC on Base.
  
  - `@talajs/api`:
    - Payment adapters can now offer customer-completed checkouts (a QR code at the register, a link online), as well as the existing synchronous `charge`. The payment waits as `PENDING` with a checkout token and an expiry. The public `/v1/checkout/{token}` shows and completes it, and it settles exactly once.
    - Expired or canceled checkouts free the balance; `sweepCheckouts` handles crons.
    - Payment modules per business: `/payment-modules` with status (not set up, ready, needs funds, off), setup, actions and turning off. Secrets are encrypted with the new `encryptionKey` option.
    - Refunds carry a `failureReason`.
    - **Breaking (adapter authors):** `charge` and `refund` now receive the business's account as a second argument; `charge` is optional.
  - New `@talajs/usdc`: `usdcOnBase()`. Customers sign an EIP-3009 authorization and pay no gas; the business's operator wallet relays it. Refunds come from a USDC float, and fail with the shortfall when it's short. Withdraw sends the float back to the business's wallet.
  - `@talajs/admin`:
    - a Payments page;
    - "How is the customer paying?" and a QR checkout at the register and on orders;
    - the customer's `/pay/:token` page;
    - refund failure messages.
  - `@talajs/db`: migration `0005_payments`. Run `tala-db migrate`.

### Patch Changes

- Updated dependencies [f10f4aa]
  - @talajs/api@0.3.0
