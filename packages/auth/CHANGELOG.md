# @talajs/auth

## 0.23.0

### Patch Changes

- Updated dependencies [b565aa2]
- Updated dependencies [71b718d]
  - @talajs/db@0.23.0
  - @talajs/contracts@0.23.0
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
  - @talajs/db@0.22.0
  - @talajs/api@0.22.0
  - @talajs/contracts@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [68f720b]
- Updated dependencies [a4676b3]
  - @talajs/api@0.21.0
  - @talajs/contracts@0.21.0
  - @talajs/db@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [c82d238]
  - @talajs/contracts@0.20.0
  - @talajs/db@0.20.0
  - @talajs/api@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [4826eac]
  - @talajs/contracts@0.19.0
  - @talajs/db@0.19.0
  - @talajs/api@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [38d2155]
  - @talajs/contracts@0.18.0
  - @talajs/db@0.18.0
  - @talajs/api@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies [59fb712]
  - @talajs/contracts@0.17.0
  - @talajs/db@0.17.0
  - @talajs/api@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies [f903b67]
  - @talajs/contracts@0.16.0
  - @talajs/db@0.16.0
  - @talajs/api@0.16.0

## 0.15.1

### Patch Changes

- Updated dependencies [40f750c]
  - @talajs/contracts@0.15.1
  - @talajs/api@0.15.1
  - @talajs/db@0.15.1

## 0.15.0

### Patch Changes

- @talajs/api@0.15.0
  - @talajs/contracts@0.15.0
  - @talajs/db@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [113a705]
  - @talajs/db@0.14.0
  - @talajs/contracts@0.14.0
  - @talajs/api@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [2566aff]
- Updated dependencies [2566aff]
  - @talajs/db@0.13.0
  - @talajs/contracts@0.13.0
  - @talajs/api@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [abf9ae1]
  - @talajs/contracts@0.12.0
  - @talajs/api@0.12.0
  - @talajs/db@0.12.0

## 0.11.0

### Patch Changes

- Updated dependencies [086e8da]
  - @talajs/db@0.11.0
  - @talajs/contracts@0.11.0
  - @talajs/api@0.11.0

## 0.10.0

### Patch Changes

- Updated dependencies [31a2c08]
- Updated dependencies [c0a1e55]
- Updated dependencies [677a707]
- Updated dependencies [119b93f]
- Updated dependencies [bcfd213]
  - @talajs/contracts@0.10.0
  - @talajs/api@0.10.0
  - @talajs/db@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [50e95c6]
- Updated dependencies [7db2e86]
- Updated dependencies [6e6e9dc]
  - @talajs/contracts@0.9.0
  - @talajs/db@0.9.0
  - @talajs/api@0.9.0

## 0.8.1

### Patch Changes

- @talajs/api@0.8.1
  - @talajs/contracts@0.8.1
  - @talajs/db@0.8.1

## 0.8.0

### Patch Changes

- Updated dependencies [ff2c89d]
- Updated dependencies [817dcd8]
- Updated dependencies [3a37d76]
- Updated dependencies [c765f24]
  - @talajs/contracts@0.8.0
  - @talajs/api@0.8.0
  - @talajs/db@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [9fffe46]
- Updated dependencies [785dca2]
  - @talajs/contracts@0.7.0
  - @talajs/db@0.7.0
  - @talajs/api@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [00d556d]
- Updated dependencies [4c2c43a]
- Updated dependencies [618f2d7]
  - @talajs/contracts@0.6.0
  - @talajs/db@0.6.0
  - @talajs/api@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [18dc85a]
- Updated dependencies [133a8cd]
  - @talajs/contracts@0.5.0
  - @talajs/db@0.5.0
  - @talajs/api@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [1d4798f]
  - @talajs/contracts@0.4.0
  - @talajs/db@0.4.0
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
  - @talajs/contracts@0.3.0
  - @talajs/db@0.3.0
  - @talajs/api@0.3.0

## 0.2.2

### Patch Changes

- e15184c: Owners can see and disconnect every app connected to their business.
  
  - `@talajs/api`: `GET /v1/tenants/{id}/connections` and `DELETE /v1/tenants/{id}/connections/{id}` (owners only). They list who connected each app (Claude and other MCP clients), its scopes and when it was last used, and disconnect one at once, without removing the person from the team.
  - `@talajs/auth`: connecting and disconnecting an app are recorded in the business's audit log (`connection.created`, `connection.revoked`).
  - `@talajs/admin`: Connected apps on the Team page for owners; connection entries in Activity.
- Updated dependencies [e15184c]
  - @talajs/contracts@0.2.2
  - @talajs/db@0.2.2
  - @talajs/api@0.2.2

## 0.2.1

### Patch Changes

- fb95937: Connect Claude (and other MCP clients) to a business, read-only for now.
  
  - New `@talajs/mcp`: `createTalaMcp` serves a stateless remote MCP server (Streamable HTTP, protocol 2025-11-25) with read tools: business overview, categories, items, modifier groups, stock levels, sales summary, modifier usage and orders. Tools run as the person through the REST API, so they can never reach more than the person can in the admin. `talaWellKnown` serves the OAuth discovery documents from the origin root. Tool definitions are also exported from `@talajs/mcp/tools`, independent of MCP.
  - `@talajs/auth`: `createTalaAuth({ oauth })` turns the deployment into an OAuth 2.1 authorization server for MCP clients, using `@better-auth/oauth-provider` 1.7.27 (no Better Auth upgrade): dynamic client registration, PKCE, opaque 15-minute access tokens bound to the MCP URL and to one business, and 30-day rotating refresh tokens. Also `resolveAccessToken` and `cleanupOAuthClients`. Each grant is for exactly one business, chosen while connecting.
  - `@talajs/api`: `?q=` name search on items, stock levels, modifier groups and categories; `GET /reports/sales` and `GET /reports/modifier-usage`; identities can be bound to one tenant and to read-only scopes.
  - `@talajs/admin`: the sign-in, business choice and consent screens for connecting an app, and Connected apps (with Disconnect) on the account page.
  - Migration `0003_mcp`: run `tala-db migrate`.
- 457c756: Assistants can propose changes, applied only once a person confirms.
  
  - `@talajs/mcp`: write tools `propose_stock_adjustment` (staff), `propose_item_change`, `propose_modifier_group_change` and `propose_category_change` (managers), plus `get_proposal`, `apply_proposal` and `discard_proposal`. Each proposal is one change with a before/after diff. Applying checks the person, the 15-minute expiry, their current role, and that the target hasn't changed since. It's idempotent.
  - `@talajs/api`: `/v1/tenants/{id}/proposals` (create, list, get, approve, apply, discard), with every step in the audit log. Tenants gain `writeApproval` (`CHAT` or `ADMIN`): with `ADMIN`, a proposal applies only after its author approves it in the admin, which a connected app can never do. Managers can now read the audit log.
  - `@talajs/admin`: Assistant changes (your proposals, the approve page, and the owner's approval setting) and Activity (the audit log, for managers and owners).
  - `@talajs/db`: migration `0004_proposals`: run `tala-db migrate`. `tala-db migrate` now warns when the database's sessions aren't in UTC. Prisma's Postgres adapters store timestamps shifted by the offset otherwise; see the `@talajs/db` README.
- Updated dependencies [fb95937]
- Updated dependencies [457c756]
  - @talajs/contracts@0.2.1
  - @talajs/db@0.2.1
  - @talajs/api@0.2.1

## 0.2.0

### Minor Changes

- ae21e81: Built-in sign-in for merchants and staff, invitations, and register PINs.
  
  - New `@talajs/auth`: optional first-party sign-in powered by Better Auth. Magic link by default (works on Workers Free), email and password opt-in (needs Workers Paid for hashing), Google wired but off. One new secret: `BETTER_AUTH_SECRET`.
  - Invitations by email (`/v1/tenants/{id}/invitations`, `/v1/invitations/accept`) for any identity source with a verified email. Sign-up is invite-only unless `allowSelfServeTenants` is set.
  - Staff PINs for registers: set in the admin, checked online with a per-register lockout (`/sync/pin`), and a `staff` sync entity plus `actorMembershipId` on mutations for offline attribution.
  - A tenant audit log for invitations, memberships, PINs and settings.
  - `Identity` gains `email`, `emailVerified` and `name`; memberships gain `email`, `displayName` and `hasPin`; `/v1/me` gains `email`, `name`, `canCreateTenant` and per-membership `membershipId` and `hasPin`.
  - Managers can now list members and invite staff to their own stores; changing members stays owner-only.
  - Migration `0002_better_auth`: run `tala-db migrate`.
  - Admin: a `better-auth` auth mode with sign-in, invitation, password reset and account screens, invitations on the Team page, and a business switcher.

### Patch Changes

- Updated dependencies [ae21e81]
  - @talajs/contracts@0.2.0
  - @talajs/db@0.2.0
  - @talajs/api@0.2.0
