# @talajs/usdc

## 0.23.0

### Patch Changes

- Updated dependencies [71b718d]
  - @talajs/api@0.23.0

## 0.22.0

### Patch Changes

- d5804ff: Much less CPU per request on Cloudflare Workers, so far fewer requests fail on the free plan's 10 ms limit.
  
  - `createDb()` now shares one Prisma client per isolate instead of building one for every request, which was most of each request's CPU. Each `TalaDb` still has its own connection, opened on its first query (a request that makes none opens nothing) and closed by `dispose()`. New: `db.run(fn)` makes that connection current, so transactions inside `fn` use it; Tala's request handlers, queue consumer, auth and MCP server already do. `createDb({ url, reuse: false })` restores a client per call. Needs `nodejs_compat`, which `@talajs/db` already needed.
  - The public shop menu is kept in memory for up to 15 seconds while the shop takes orders, and is built again as soon as the business changes something. It now sends an `ETag` and answers `If-None-Match` with `304`. A shop key that isn't shaped like one is turned away without a database lookup.
  - The register's Online button checks for orders every minute, rather than every 15 seconds, while its tab is hidden.
  - `@talajs/usdc` builds its chain client on first use, not for every request.
  
  No configuration changes and no migration.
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
