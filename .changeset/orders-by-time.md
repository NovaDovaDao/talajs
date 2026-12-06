---
"@talajs/contracts": patch
"@talajs/db": patch
"@talajs/api": patch
"@talajs/admin": patch
"@talajs/mcp": patch
"@talajs/usdc": patch
"@talajs/wompi": patch
"@talajs/dte-sv": patch
---

Order lists sorted by time, and adapters that share the app's API.

- **Fix: "newest first" order lists were out of order** when registers made random (v4) ids, as the web register did. `GET /orders` and a customer's order history now sort by when each order was opened (the id breaks ties), and page with an opaque cursor (`nextCursor` is no longer an id). An order's lines, payments and refunds are listed in the order they happened.
- **Order, line, payment and refund ids from clients must be UUIDv7** (time-ordered; `uuidv7()` in `@talajs/contracts`). Others are refused with 400. The register and admin now make v7 ids.
- **`@talajs/usdc`, `@talajs/wompi` and `@talajs/dte-sv` peer-depend on `@talajs/api`** instead of bundling their own: install them next to it. Apps no longer need an override to make `@talajs/dte-sv` use their API.
- Releases check that every published package is at the same version and that internal ranges include it.
- Run `tala-db migrate` for migration `0011` (add-only: two indexes on `order`).
