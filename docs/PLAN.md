# Tala: design and roadmap

Status: **approved 2026-11-16.** Decisions on the open questions are in §7. Progress is tracked in §6.

Tala is being rebuilt as a lean, open-source (Apache-2.0), multi-tenant commerce core for cafés and lounges. It runs cheaply on Cloudflare and is meant to be embedded in someone else's Worker. This document covers where Tala came from, the architecture, a schema draft, the build order and the decisions taken along the way.

Ground rules for the rewrite:

- Business-agnostic. No consumer-specific code, names, or configuration in this repo.
- One source of API truth: Zod contracts.
- Scale to zero: no always-open DB connections, no long-running servers.
- The register never needs the cloud to complete a sale.

---

## 1. Background

Tala started as a NestJS + Apollo GraphQL server with a Vue admin, Auth0, Stripe and Coinbase webhooks, on AWS and then Netlify. This rewrite replaced all of it; none of that code is in this repository. Problems found in the old design shaped the new one:

- **Webhooks:** unverified signatures, fire-and-forget handlers and non-idempotent processing (a retry decremented stock and resent the receipt twice). → Provider events are stored, verified and processed idempotently from a queue (§2.3).
- **Side effects inside transactions:** emails were sent inside the payment transaction. → Domain events are written to an outbox in the transaction and acted on after commit.
- **Inventory:** read-then-write updates could oversell under concurrency. → A single conditional decrement with a ledger (§2.4).
- **No tenant model:** an auth subject copied onto every row, scoping repeated by hand, a globally unique customer email. → Tenants, memberships and composite foreign keys, with scoping enforced in one place.
- **Money:** a hard-coded currency, rounding that didn't add up (`subtotal + tax ≠ total`), tax rates parsed out of JSON. → Integer minor units with a currency everywhere and one tested pricing function.
- **Order lines as a JSON blob:** no line-level voids, refunds or reporting. → Snapshotted order lines.
- **Long-lived HS256 session tokens with no revocation.** → Identity from Cloudflare Access or OIDC; Tala issues no session tokens of its own.

---

## 2. Target architecture

```
consumer Worker
 ├─ app.route('/tala', createTalaApp({ db, auth, payments, hooks }))   ← Hono sub-app
 ├─ queue: createTalaQueueConsumer({ db, payments, hooks })            ← webhooks, events
 └─ assets: @talajs/admin/dist (Workers static assets, SPA fallback)

           │ Neon serverless driver (HTTP / per-request WebSocket) or Hyperdrive
           ▼
 Postgres ── schema "tala" (owned by Tala, own migration table) ── consumer's schemas
```

### 2.1 API: Hono app factory

```ts
const tala = createTalaApp({
  db: (env) => createDb({ url: env.DATABASE_URL }),      // per-request client
  auth: cloudflareAccess({ teamDomain, audience }),     // or oidc({...}) or a custom adapter
  payments: [cash(), stripe({ secretKey, webhookSecret }), crypto({ ... })],  // payment-method adapters
  mailer: resend({ apiKey, from }),                     // optional; enables receipts
  queue: (env) => env.TALA_QUEUE,
  hooks: { onEvent: async (evt, ctx) => { /* analytics, custom side effects */ } },
})
app.route('/tala', tala)
export default { fetch: app.fetch, queue: createTalaQueueConsumer({ ... }) }
```

- **REST + Zod, not GraphQL.** Nothing here needs GraphQL's flexibility, and dropping it gives a smaller Worker bundle, plain HTTP caching, and an RPC-shaped sync endpoint. Routes are declared with `@hono/zod-openapi`, so we get validation, an OpenAPI document and a typed `hc` client from the same Zod schemas.
- Handlers are thin. Domain logic lives in plain functions `(ctx: TenantCtx, input) => result` that can be tested without HTTP.
- **Auth is an adapter**: `authenticate(req) → Principal | null`, where `Principal = { kind: 'staff' | 'terminal' | 'service', tenantId, subject, roles, storeIds? }`. Built-in adapters: Cloudflare Access (verifies `Cf-Access-Jwt-Assertion` against the team JWKS), generic OIDC bearer (`jose`), and terminal tokens (always on). Staff identities map to tenants through a `membership` table. *(Changed 2026-11-24, see §7.10: Tala no longer "never issues its own staff sessions"; the optional `@talajs/auth` does, for merchants.)*
- **Tenancy is enforced in one place.** Middleware resolves the `Principal`, then hands handlers a `TenantDb`: a Prisma client extended (`$extends` query component) to inject `tenantId` into every `where` and `create` for tenant-owned models. The raw client isn't reachable from handlers. On top of that, the database rejects cross-tenant references through composite FKs `(tenant_id, x_id) → (tenant_id, id)`. Postgres RLS is a possible later hardening; it's not needed for v1.

### 2.2 Database

- **Prisma 7.10** (Rust-free client with driver adapters), Postgres, `multiSchema` with everything in schema `tala`. The package generates two clients from one schema (`runtime = "nodejs"` and `runtime = "workerd"`) and picks one through the `workerd` export condition. Prisma 8 is in release candidate; re-evaluate before 0.1.0.
- **Connections** (`createDb({ url, driver })`, one client per request, disposed in `ctx.waitUntil`):
  - `neon`: Neon serverless driver over a per-request WebSocket `Pool`. It supports interactive transactions and holds nothing open after the request.
  - `pg`: node-postgres, used with Hyperdrive (`nodejs_compat`), local Postgres, or any other host.
  - Neon's HTTP mode is **not** offered. Its Prisma adapter rejects every transaction ("Transactions are not supported in HTTP mode"), and order commit and payment processing need them.
  - See §6, M1 results, for what was verified and what still needs a real Neon project.
- **Migrations:** authored with `prisma migrate diff`, shipped as plain SQL in the `db` package (`migrations/0001_init.sql`, …) and applied by a small bundled runner (`tala-db migrate`). The runner:
  - records history in **`tala._migrations`** (name, checksum, applied_at), so it never touches a consumer's `_prisma_migrations`,
  - takes a `pg_advisory_lock` so concurrent deploys are safe,
  - refuses to run if an applied migration's checksum has changed,
  - can run from CI or from Node, and needs no Prisma CLI on the consumer side.

  Consumers keep their own schema and migration tool, whatever it is. Their tables may reference `tala.*` but not the other way round.
- **IDs:** UUIDv7 everywhere, client-generatable. Terminals create order and line ids offline, and those ids double as dedupe keys.
- **Money:** `Int` minor units plus `currency char(3)` on every monetary row. One currency per order. Each store has a default currency.

### 2.3 Async work: webhooks → Queues

1. `POST /webhooks/:provider` verifies the signature over the **raw body**. Stripe uses `constructEventAsync` with SubtleCrypto; the crypto provider uses its HMAC with constant-time compare.
2. `INSERT INTO provider_event … ON CONFLICT (provider, external_id) DO NOTHING`. This is the dedupe point. If the DB is unreachable, return 5xx so the provider retries.
3. Enqueue `{ providerEventId }` to Cloudflare Queues and return 200.
4. The consumer loads the event, skips it if `processed_at` is set, applies it in one transaction (payment status → order state → inventory), sets `processed_at`, and *then* emits domain events (`order.completed`, `payment.refunded`, …) to `hooks.onEvent`. Failures retry with backoff and go to a DLQ after N attempts.
5. Events that arrive out of order are fine: processing goes from the stored event plus a provider re-fetch, not from earlier events having arrived.

### 2.4 Inventory and concurrency

Online and admin orders decrement stock inside the order-commit transaction with a single conditional statement:

```sql
UPDATE tala.stock_level SET on_hand = on_hand - $qty
WHERE tenant_id = $t AND id = $id AND (on_hand >= $qty OR NOT track_strictly)
RETURNING on_hand;
```

If no row comes back, the transaction aborts with an `insufficient_stock` error. Every change also appends to `stock_movement`, an auditable ledger. Postgres row locks make this safe under concurrency, so **a Durable Object isn't needed for correctness**. DOs stay available for later real-time features (live tab or KDS fan-out).

**Offline sales are facts, not requests.** A sale the register already completed is never rejected. If applying it drives stock negative, the movement is recorded and a `review_item` (`negative_stock`) is opened.

### 2.5 POS terminals and offline sync

- **Registration:** an admin creates a terminal for a store and gets a one-time pairing code (short TTL). The terminal exchanges the code for a long-lived **opaque token**. Only `sha256(token)` is stored. Tokens are scoped to one tenant and one store plus `scopes[]`, revocable (`revoked_at`) and rotatable, and `last_seen_at` is tracked.
- **Push** (`POST /sync/push`): a batch of mutations, each `{ id: uuid, terminalId, clientTs, type, payload, baseVersion? }`. The server inserts into `sync_mutation` with `UNIQUE (tenant_id, id)`. Duplicates return the stored result. Each mutation gets back `applied | duplicate | conflict(reviewItemId)`. Mutations apply in client order within a batch, and one conflict doesn't block the rest.
- **Pull** (`GET /sync/pull?cursor=`): a catalog, price and config change feed ordered by a per-tenant monotonic `change_seq`, so terminals stay current without full reloads.
- **Conflicts never drop data.** Examples: a stale `baseVersion` on a tab edit, a price mismatch beyond tolerance, a void after a refund, negative stock. Each one becomes a `review_item` with the original payload, a reason and a resolution. They're resolved in the admin.
- **Order numbers:** terminals assign `T{terminalCode}-{seq}` offline. Server-created orders use a per-store counter. Both are display numbers only; the UUID is the identity.
- Contracts for the sync protocol live in `@talajs/contracts`, so a future Tauri terminal shares them.

### 2.6 Admin

- *(Changed 2026-11-22, see §7.8.)* React 19 + Vite + Tailwind 4 + shadcn/ui, rebuilt against the REST API, with types from contracts.
- Built once and configured at runtime: the build fetches `./tala-admin.json` (`{ apiBase, auth: { mode: 'access' | 'oidc' | 'none', issuer?, clientId? } }`), so the same published `dist/` works for every deployment.
  - With Cloudflare Access, the admin does nothing: same-origin cookies, and the API's Access adapter verifies the assertion.
  - With OIDC, it uses an authorization-code + PKCE flow (`oauth4webapi`).
  - With built-in sign-in (`better-auth`, §7.10), same-origin httpOnly session cookies; the admin has sign-in, invitation, password reset and account screens.
- It's served from Workers static assets with SPA fallback, and the base path is configurable so it can mount under `/admin`.

---

## 3. Packages and versioning

| Package | Contents | Runtime deps |
|---|---|---|
| `@talajs/contracts` | Zod schemas and inferred types for every request, response and event; money/tax pure functions; sync protocol | `zod` |
| `@talajs/db` | Prisma schema, generated client, SQL migrations, `tala-db` migration CLI, `createDb()`, `TenantDb` extension | `@prisma/client`, adapters |
| `@talajs/api` | `createTalaApp`, `createTalaQueueConsumer`, auth adapters, payment adapters as subpath exports (`@talajs/api/payments/stripe`) so unused providers aren't bundled | `hono`, `@talajs/contracts`, `@talajs/db` |
| `@talajs/admin` | Static `dist/` (React) and a tiny `serveAdmin()` helper | none at runtime |

There's also `examples/worker`, which isn't published. It's a complete `wrangler.jsonc` reference deployment that doubles as the end-to-end test harness.

**Names:** npm scope `@talajs` (the org exists; nothing is published yet). `@talajs/pos` is reserved for the future terminal app.

**Versioning:**

- Changesets in **fixed (lockstep) mode**: all four packages share one version, so consumers never have to work out a compatibility matrix.
- Stay on `0.x` until terminal sync and a production consumer are live. Until then, a minor bump may break; after 1.0, normal semver applies.
- **Any release that adds a migration is at least a minor bump**, and the changelog says "run `tala-db migrate`".
- Destructive schema changes use expand/contract across two releases.
- Releases are published from GitHub Actions with npm provenance. A git dependency works for early testing, but published builds are the supported path.

---

## 4. Schema draft (schema `tala`)

Every table except `tenant` has `tenant_id`. Every unique key is per tenant. All FKs between tenant-owned rows are composite `(tenant_id, …)`. `created_at` and `updated_at` are omitted below for brevity.

```prisma
// ── tenancy & access ───────────────────────────────────────────
model Tenant      { id, name, slug @unique, defaultCurrency, disabledAt? }
model Store       { id, tenantId, name, slug, currency, timezone, pricesIncludeTax Boolean,
                    @@unique([tenantId, slug]) }
model Membership  { id, tenantId, subject /* IdP sub or email */, role /* owner|manager|staff */,
                    storeIds String[], @@unique([tenantId, subject]) }
model Terminal    { id, tenantId, storeId, name, code /* short, for order numbers */,
                    tokenHash? @unique, pairingCodeHash?, pairingExpiresAt?, scopes String[],
                    lastSeenAt?, revokedAt?, @@unique([tenantId, storeId, code]) }

// ── catalog ────────────────────────────────────────────────────
model TaxRate        { id, tenantId, name, rateBps Int /* 825 = 8.25% */, archivedAt? }
model Category       { id, tenantId, name, sortOrder, parentId? }
model Item           { id, tenantId, name, description?, taxRateId?, archivedAt?, version Int }
model ItemCategory   { tenantId, itemId, categoryId, sortOrder, @@id([tenantId, itemId, categoryId]) }
model Variant        { id, tenantId, itemId, name /* "12oz" */, sku?, priceMinor Int, currency,
                       stockLevelId?, sortOrder, archivedAt?, @@unique([tenantId, sku]) }
model ModifierGroup  { id, tenantId, name /* "Milk" */, minSelect Int, maxSelect Int }
model Modifier       { id, tenantId, groupId, name /* "Oat" */, priceDeltaMinor Int, stockLevelId?, archivedAt? }
model ItemModifierGroup { tenantId, itemId, groupId, sortOrder, @@id([tenantId, itemId, groupId]) }
model StoreItem      { tenantId, storeId, itemId, available Boolean, priceOverrideMinor?  /* per-location */ }

// ── inventory ──────────────────────────────────────────────────
model StockLevel     { id, tenantId, storeId, name, unit, onHand Int, trackStrictly Boolean }
model StockMovement  { id, tenantId, stockLevelId, delta Int, reason /* sale|void|refund|adjust|recount|receive */,
                       orderLineId?, syncMutationId?, note?, actor }

// ── customers ──────────────────────────────────────────────────
model Customer       { id, tenantId, name?, email?, phone?, marketingOptIn Boolean,
                       @@unique([tenantId, email]), @@unique([tenantId, phone]) }
model CustomerNote   { id, tenantId, customerId, body, author }
model Tag            { id, tenantId, name, @@unique([tenantId, name]) }
model CustomerTag    { tenantId, customerId, tagId, @@id([tenantId, customerId, tagId]) }
// order history = orders by customer_id (no separate table)

// ── orders, tabs ───────────────────────────────────────────────
enum OrderStatus { OPEN /* tab or cart */  COMPLETED  VOIDED }
model Order          { id /* client UUID */, tenantId, storeId, terminalId?, customerId?,
                       number String, status, isTab Boolean, tabName?,
                       currency, subtotalMinor, discountMinor, taxMinor, totalMinor, tipMinor,
                       openedAt, completedAt?, voidedAt?, voidReason?, version Int,
                       source /* pos|online|admin */, @@unique([tenantId, storeId, number]) }
model OrderLine      { id, tenantId, orderId, variantId?,
                       itemName, variantName?, unitPriceMinor, quantity, taxRateBps,   // snapshots
                       modifiersTotalMinor, lineTotalMinor, note?,
                       voidedAt?, voidReason?, addedAt /* tabs: when added */ }
model OrderLineModifier { id, tenantId, orderLineId, modifierId?, groupName, name, priceDeltaMinor }  // snapshot

// ── payments ───────────────────────────────────────────────────
enum PaymentMethod   { CASH  CARD  CRYPTO }
enum PaymentStatus   { PENDING  SUCCESS  FAILED  CANCELED }
model Payment        { id, tenantId, orderId, method, provider? /* stripe|crypto|… */, status,
                       amountMinor, currency, tipMinor, externalId?, asset? /* "USDC" */,
                       terminalId?, failureReason?, @@unique([provider, externalId]) }
model Refund         { id, tenantId, paymentId, amountMinor, currency, reason, status,
                       externalId?, lineIds String[] /* optional: which lines */, actor }
model PaymentAccount { id, tenantId, provider, externalAccountId, status, @@unique([tenantId, provider]) }
model ProviderEvent  { id, provider, externalId, tenantId?, type, payload Json,
                       receivedAt, processedAt?, attempts Int, lastError?, @@unique([provider, externalId]) }

// ── sync & review ──────────────────────────────────────────────
model SyncMutation   { id /* client UUID */, tenantId, terminalId, type, payload Json, clientTs,
                       receivedAt, status /* applied|duplicate|conflict|rejected */, result Json?,
                       @@id([tenantId, id]) }
model ReviewItem     { id, tenantId, kind /* sync_conflict|negative_stock|payment_mismatch */,
                       subjectType, subjectId, syncMutationId?, details Json,
                       status /* open|resolved|dismissed */, resolution Json?, resolvedBy?, resolvedAt? }
model ChangeLog      { seq BigInt @id @default(autoincrement()), tenantId, entity, entityId, op }  // pull feed
```

How the domain rules map onto this:

- **Tab:** `Order { status: OPEN, isTab: true, tabName }`. *Add* appends `OrderLine`s and bumps `version`. *Complete* takes payment(s) and sets `COMPLETED` once `Σ successful payments − refunds ≥ total`. Split tender is just multiple `Payment` rows.
- **Void:** before payment, a line void (`OrderLine.voidedAt`) or an order void (`VOIDED`). Both restock through `StockMovement(reason: void)`. **Refund:** after payment, a `Refund` row against a `Payment`, with optional restock.
- **Tax:** computed in `@talajs/contracts` as a pure function. Line amounts are grouped by `taxRateBps` and rounded half-up once per rate per order. `pricesIncludeTax` per store handles VAT-style menus. The same function runs on the server and on terminals, so offline totals match.
- The old `Checkout` maps to `Payment`; `CheckoutMethod.BITCOIN` becomes `CRYPTO` + `asset`.

---

## 5. Repository layout

```
tala/
├─ packages/
│  ├─ contracts/      src/{money,tax,catalog,orders,payments,customers,sync,events}.ts
│  ├─ db/             prisma/schema.prisma, migrations/*.sql, src/{client,tenant,migrate}.ts, bin/tala-db
│  ├─ api/            src/{app.ts,queue.ts,middleware/,routes/,domain/,auth/,payments/}
│  └─ admin/          React app
├─ examples/worker/   wrangler.jsonc, src/index.ts (mounts everything), e2e tests
├─ docs/              PLAN.md, architecture, sync-protocol.md, adapters.md
├─ .changeset/  pnpm-workspace.yaml  tsconfig.base.json (strict)  biome.json  LICENSE
```

Tooling: pnpm workspaces, TypeScript `strict` (+ `noUncheckedIndexedAccess`), Biome for lint and format, Vitest 5 with `@cloudflare/vitest-plugin` for API tests (the renamed successor of `vitest-pool-workers`), and a Postgres service container in CI (plus an optional Neon branch per PR). Tests run in workerd, not Node.

---

## 6. Milestones

Each one ends green in CI with a conventional-commit history on `feat/cloudflare-core` (or a follow-on branch per milestone). Nothing gets pushed without asking.

| # | Milestone | Exit criteria |
|---|---|---|
| **M0** | Cleanup ✅ | old demo and third-party game code removed, Apache-2.0, plan approved, README rewritten to the "embeddable core" positioning |
| **M1** | Foundations and DB spike ✅ (one item open, see below) | pnpm + strict TS + Biome + Vitest + Changesets + CI; `contracts` (money/tax and their tests); `db` with the full schema, `0001_init.sql`, `tala-db migrate` with its own history table; spike results recorded for Prisma 7 on workerd (Neon HTTP vs WebSocket vs Hyperdrive, interactive transactions, cold start, scale to zero) |
| **M2** | API skeleton, tenancy, catalog ✅ | `createTalaApp`, auth adapters (Access, OIDC, test), `TenantDb` + cross-tenant tests, CRUD for stores/categories/items/variants/modifiers/tax/stock, customers + notes + tags, OpenAPI doc served; `examples/worker` deploys |
| **M3** | Orders, tabs, inventory ✅ | order create/commit with line snapshots, tabs (open/add/complete), voids, the conditional stock decrement with ledger, plus a concurrency test that proves no oversell under parallel commits |
| **M4** | Payments and async ✅ | cash refunds (with optional restock); the payment adapter interface (no card or crypto adapters yet, see §7.7); domain events → Queue → idempotent consumer → `hooks.onEvent`; Resend receipts; duplicate and replay tests. Provider webhooks wait for a real adapter. **The old NestJS `packages/api` is deleted here.** |
| **M5** | Terminals and sync ✅ | pairing, opaque tokens, revoke/rotate; `/sync/push` with dedupe and the review queue, `/sync/pull` change feed; protocol doc; a fake-terminal test suite (offline sale → push twice → one order; conflicting tab edit → review item) |
| **M6** | Admin port ✅ (React, see §7.8) | Vue/daisyUI upgrade, typed client, runtime config, Access/OIDC/none auth modes; views for catalog, orders/tabs, customers, terminals, review queue, payment-account onboarding; served from static assets in the example. **The old `packages/web` is deleted here.** |
| **M7** | Publish 0.1.0 ✅ (2026-11-24) | README, docs, adapters guide, example; Changesets release with provenance; first consumer integrates from npm |

M1 is the only milestone with real technical risk (Prisma 7 on workerd and transaction support for each driver). If the spike turns up a blocker, we'll revisit before starting M2.

### M1 results (2026-11-16)

Verified, in `examples/worker/test/spike-db.test.ts` (inside workerd, through a local Hyperdrive binding to Postgres) and `packages/db/src/*.test.ts`:

- The workerd Prisma client runs under workerd with the `pg` adapter through Hyperdrive. Interactive transactions commit and roll back correctly.
- **No oversell:** 12 concurrent transactions run a conditional decrement on a stock level of 5 (`updateMany where onHand >= n`, `decrement`). Exactly 5 succeed, the level ends at 0, and there are 5 ledger rows. No raw SQL and no Durable Object needed.
- **Tenant isolation:** the scoped client can't read, update or delete another tenant's rows, even by id. The composite FKs reject a cross-tenant reference written through the *unscoped* client. Customer email is unique per tenant.
- **`tala-db migrate`:** runs once, is a no-op on re-run, serialises concurrent runs, rolls back a failing migration, refuses edited or unknown migrations, and never creates `_prisma_migrations`.
- **Worker bundle** (example plus Prisma): 4.4 MiB raw, **1.39 MiB gzip**, which fits the Workers Free 3 MB limit. The query-compiler wasm (3.4 MB raw) is most of it.
- **Cold start:** client init plus first query is about 0.5 s locally (wasm compile). Warm transactions take 16–40 ms.

**Still open (needs a Neon project):** the `neon` WebSocket driver against real Neon from a deployed Worker, cold-start latency there, and whether a Neon compute suspends between requests under each driver. That includes Hyperdrive's pooled origin connections, which may keep a compute awake. This doesn't block M2: both drivers sit behind the same `createDb`, and the API code doesn't depend on which one is used.

---

## 7. Decisions (2026-11-16)

1. **npm scope:** `@talajs` (see §3). `@tala` was taken on npm (2026-11-22); `@tala` is held on JSR for possible future use (see 9).
2. **Data:** clean start. The old `20240524035724_init` migration and its data aren't carried over, and there's no import tooling.
3. **Stripe** *(deferred, see 7)* is a payment-method adapter (`method: CARD`, `provider: stripe`) on the current Stripe API version, pinned through the SDK and recorded in the adapter. The model is **Connect with Tala as the platform**: each tenant onboards a connected account (`PaymentAccount`), and charges run on that account. The platform keys belong to the deployment's operator.
4. **Crypto/USDC** *(deferred, see 7)*: still an adapter. Confirm the current provider API first.
5. **Online storefront:** public storefront endpoints (menu browsing, customer checkout) are deferred until after 0.1.0. The data model already supports them (`Order.source = online`).
6. **Email:** **Resend**, behind a small `Mailer` interface (`@talajs/api/email/resend`, plain `fetch`, Workers-safe). When a mailer is configured, the queue consumer sends receipts on `order.completed`, outside any DB transaction and idempotent per order. Without a mailer, no email is sent.
7. **Payments are cash-only for now (2026-11-19).** The processor first considered was a bank's "ePay Retail" card API. Its public help pages aren't enough to build on:
   - There are only two ISO 8583-style authorization endpoints, plus one that sends SMS/email.
   - Authentication, base URLs, a sandbox, response models and response codes aren't documented.
   - There's no refund, void, status lookup, webhook, tokenization or hosted-page flow.
   - Raw PAN, track data, PIN block and CVV go in the request body, which would put the Worker in PCI scope.

   Card (Stripe) and crypto adapters are deferred as well. Revisit if a processor provides a full integration guide with sandbox credentials. M4 keeps a small adapter interface so a card processor can be added later without schema changes.
8. **Admin: React 19 + shadcn/ui instead of Vue (2026-11-22).** The admin is rebuilt rather than ported: React 19, Vite 8, Tailwind 4, shadcn/ui (Radix, "nova" preset), React Router 8 and TanStack Query. The shadcn MCP server is configured in `.mcp.json` for Claude Code. The legacy Vue admin was deleted.
9. **Registry: npm, not JSR (2026-11-22).** A JSR dry run hit three blockers:
   - every exported Zod schema fails JSR's slow-types check (132 errors in contracts), and the opt-out ships no `.d.ts` to Node and pnpm users;
   - JSR refused Prisma's `.wasm` query compiler whatever include/exclude rules were tried;
   - JSR's docs don't cover `bin` or export conditions (`workerd`).

   The admin's built assets don't fit JSR either. Tala ships to npm as `@talajs/*`. The JSR `@tala` scope stays reserved, e.g. for publishing `@talajs/contracts` there later.
10. **Built-in merchant sign-in with Better Auth (2026-11-24).** This reverses §2.1's "Tala never issues its own staff sessions". A café owner can't be expected to set up a Zero Trust application or an identity provider, and baristas need to accept an invite and reset a password on their own. So a new, optional `@talajs/auth` package wraps Better Auth and becomes the default sign-in for merchants and staff. Access, OIDC and service tokens stay for operators, automation and enterprises. Design and doc findings: [`docs/design/better-auth.md`](design/better-auth.md). The decisions:
    - Better Auth only answers "who is this person". Authorization stays in `membership`. Its organization plugin isn't used.
    - A separate package, so consumers who don't use it don't install it. Its tables live in a `tala_auth` schema (migration `0002`).
    - Magic link is the default, because it runs on Workers Free. Password sign-in is opt-in and needs Workers Paid for its hashing CPU. Google is wired but off.
    - Invitations live in `@talajs/api` and work with any identity source that gives a verified email.
    - Sign-up is invite-only unless `allowSelfServeTenants` is set (off by default).
    - Register PINs only attribute an action offline; anything that needs a manager is checked online.
    - Operators use a separate, Access-protected hostname on the same Worker, because Access in front of `/admin` would lock merchants out of the sign-in screen.
    - A tenant audit log covers invitations, memberships and PINs. Sign-in history comes from Better Auth's session rows.
12. **Payments beyond cash: USDC on Base first (2026-11-29).** This reverses decision 7. Design and research: [`docs/design/payments.md`](design/payments.md).
    - **Stripe** isn't available to Salvadoran businesses (accounts, Terminal or stablecoins). **Wompi** (Banco Agrícola) is the best local card API and comes later.
    - **USDC on Base is gas-free for customers:** EIP-3009 authorizations, relayed by a per-business operator wallet. Its key is generated by Tala and encrypted under `TALA_ENCRYPTION_KEY`; it only holds the business's gas ETH and a USDC refund float. Payments go straight to the business's own wallet.
    - **Refunds** happen inside Tala, from the float. They fail with the shortfall when it's short.
    - **Core:** asynchronous, customer-completed payments, with a checkout token, an expiry, and settlement that happens once. Payment modules carry a status (not set up, ready, needs funds, off).
    - Released as **0.3.0**.
13. **Staff profiles and a time clock (2026-11-30).** Design: [`docs/design/staff.md`](design/staff.md); guide: [`docs/staff.md`](staff.md).
    - **Scope:** Tala stops at approved hours, exported cleanly. Payroll, deductions, country overtime rules, tip pooling and geofencing are hand-offs.
    - **PINs move to staff profiles,** unique per business. People who work shifts don't need to sign in. Existing PINs must be set again once.
    - **Clock events are append-only;** corrections are new events, and shifts are rebuilt from them. Shifts belong to the store's business day (cut-off 04:00 by default).
    - **Approval** per person or for everyone who worked; approved timecards are locked until an audited reopen. Pay rates keep history.
    - **Phase 1** (staff and time clock) is **0.4.0**; scheduling is phase 2.
14. **A register for the counter (2026-12-01).** Two phases, each a minor release.
    - **Phase 1 (0.5.0):** the admin's Register made for touch screens, on shared screens in a private `@talajs/register` package (with the shadcn components moved to a private `@talajs/ui`). The screens talk to a `RegisterData` interface: the admin implements it over REST, the POS app will over a local database and the sync outbox.
    - **Card payments on an external terminal** are recorded with `external: true` (provider `external`, an optional `reference`); refunds of them are recorded the same way. Card processors that Tala drives stay payment adapters.
    - **Phase 2:** `@talajs/pos`, a Tauri 2 app for Android tablets first, offline-first over the sync protocol. Its platform choices are researched and written down before building.
15. **Customer display and Wompi (2026-12-01).** In three steps: (A) `@talajs/wompi`, a payment module, usable from the admin's register now; (B) a customer-facing display in `@talajs/register` behind a small channel interface (a second window over `BroadcastChannel` in the admin); (C) the POS app's LAN display server. Kept generic: card terminals are `CARD` (external), QR payments are checkouts with a provider; Wompi credentials are per business, encrypted; confirming a QR payment by hand is for managers, recorded as external and logged; a bank's static QR without an API is an uploaded image with cashier confirmation; the display URL carries a pairing key.
    - **Step B built (2026-12-11).** `@talajs/register` sends `DisplayState`s (idle, cart, paying with an optional QR code, done) through a `DisplayChannel` and draws them with `CustomerDisplay`. The admin's channel is a `BroadcastChannel` to a `/display` window with the pairing key in its hash, so it's limited to one browser on one computer. A separate tablet facing the customer waits for step C. The display holds no state of its own: a reopened display catches up. Sending never blocks or fails a sale.
16. **Promotions and discounts (2026-12-09).** Design: [`docs/design/promotions.md`](design/promotions.md). First promotion: a free espresso with any order paid in full in USDC.
    - **One model for automatic promotions, codes and manual discounts.** Every discount is recorded per order line (`order_discount`), and tax is computed on what's left, so refunds, credit notes, DTE documents and reports work from lines.
    - **One engine,** `planPromotions()` in `@talajs/contracts`, pure, shared by the API and registers. Conditions and rewards are typed JSON: new kinds need no migration, and a register that doesn't know one skips the promotion.
    - **Payment promotions apply when the payment is created**, if that one payment covers the whole balance, and the payment is for the reduced balance. They come off if it's canceled, fails or expires. v1 conditions name a payment module (USDC, Wompi), whose checkout shows the reward first.
    - **The reward never counts towards qualifying.** A free item is the variant at its price with a 100% discount (extras still charged), added if it isn't in the cart.
    - **Manual discounts** (line or order, amount or percent, with a reason) are limited per business; above the limit a manager's PIN approves them, checked online. Order-wide discounts are shared over the lines so tax stays per line.
    - **Promo codes** are entered online and stay on the order until removed. Their use limit counts open and completed orders, so a code can't be oversold.
    - **Automatic promotions (2026-12-10)** don't need a payment condition. They're worked out again whenever an order's lines change online, and frozen once a payment is under way. A `schedule` condition (days and times in the store's time zone) covers happy hour. Use limits don't count orders refunded in full, or open orders untouched for a day. Promotions are in the sync feed, so the POS app can price them offline.
    - **Phases:** 0.9.0 the foundation, the USDC promotion, manual discounts and promo codes; 0.10.0 automatic promotions, schedules, discount reports and MCP tools. The offline review queue for discounts and codes waits for the POS app.
17. **Kitchen screen is opt-in per store (2026-12-11).** A store that doesn't use it shouldn't pile up hours-old tickets.
    - A store setting, `kitchen_since`: off by default, for new and existing stores. A manager turns it on from Stores or the Kitchen page.
    - The screen shows only lines added after it was turned on, so turning it on never starts with a backlog. Turning it off and on again starts from scratch.
    - The Kitchen item is hidden from the menu while it's off.
18. **Charts on the Overview, for managers (2026-12-11).** One request, `GET /reports/overview`, built in SQL by business day in the store's time zone.
    - Today's sales, orders, average order and tips, each against the same weekday last week **up to the same time**.
    - Today by hour against a typical day (the average of the last four of that weekday), the last 14 days, a weekday × hour busy grid, best sellers, and the payment mix.
    - No pie, donut or radar charts: bars, a segmented bar and a heat grid compare more accurately. Staff keep the plain cards.
19. **Item images (2026-12-11).** Design: [`docs/design/images.md`](design/images.md).
    - One original per image in the business's storage (R2 in the example worker), resized on request to a few fixed widths and cached for good.
    - Behind an `ImageStorage` interface passed to `createTalaApp`, so `api` doesn't depend on Cloudflare.
    - Free at café scale. Hosted Cloudflare Images was rejected: it charges per image delivered.
20. **Loyalty points (2026-12-13).** Design: [`docs/design/loyalty.md`](design/loyalty.md).
    - Built into Tala rather than on the Deloco protocol (`NovaDovaDao/deloco-protocol`). Deloco only sees on-chain sales, knows customers by wallet, and would add an online step to the sale.
    - Follows Deloco's `LoyaltyFacet` rules: points per unit spent, a redemption rate, minimum spend, a per-order cap, referral points, and multipliers for regulars (Deloco's 1.1× and 1.25× as defaults, configurable).
    - A ledger per customer in Postgres. Each change emits `loyalty.changed`, which is the hook for moving to Deloco once several businesses share points.
    - Points are earned when an order completes (offline sales too) and spent online at the register as a discount. Refunds take back points in proportion, and a balance can go below zero; Deloco shrinks the refund instead.
21. **Online ordering (2026-12-15).** Design: [`docs/design/online-ordering.md`](design/online-ordering.md).
    - **Channels**, as in Medusa: each has a publishable key and sells every item or an allow list. Release 1 is the business's own website; partner sites get their own channels in release 2.
    - **Storefront:** `<tala-shop>`, a web component (Preact, shadow DOM) behind a floating bag, served by `serveShop`. The order status page is part of the checkout page.
    - **Paid first:** an online order is `AWAITING_PAYMENT` until its payments cover the total, through any payment module with a hosted checkout. Paid orders go to the register and the kitchen at once; each store has a pause switch.
    - **Pickup** as soon as possible or a time later today, within the store's online hours. Payment is due in 15 minutes, or 30 minutes before a later pickup; the sweep cancels unpaid orders and puts their stock back.
    - **The email comes first,** so the customer gets the link to pay, a reminder after a failed or expired checkout, and paid, ready and canceled emails.
22. **Online ordering, release 2 (2026-12-16).** Design: [`docs/design/online-ordering-2.md`](design/online-ordering-2.md).
    - **Partner channels:** each channel has its own display name, colors and logo, served with the menu. The shop API is documented for partners with its own OpenAPI document. Sales are reported by channel. No prices per channel or commissions yet.
    - **Other days:** each store takes orders up to 14 days ahead. Payment is due within 24 hours at most; the kitchen sees the order on its day.
    - **The order is the quote:** codes, points and the tip are added to a placed order waiting for payment, so the register's rules apply unchanged.
    - **Customer accounts** per business, signed in with a code by email (and a link when the channel has a website). Spending points needs a signed-in customer.
23. **Tables, checks and hand-offs (2026-12-19).** Design: [`docs/design/tables.md`](design/tables.md).
    - **Floor as configuration:** sections and tables (table, booth, seat) per store, with an optional spot on a small grid drawn with CSS grid. No canvas editor.
    - **Several checks per table.** Split by item into a new check, or evenly at payment.
    - **Move, merge, hand off:** lines move with their own discounts; nothing that would overpay the tab left behind or break a payment under way. A merged tab is voided with `merged_into_id` and isn't counted as a void at close-out.
    - **Who to hand off to** comes with the floor (the store's staff, names only), since listing staff profiles is for managers.
    - **Online** (`RegisterData.floor`), like discounts; selling and paying don't depend on it.
24. **Languages for online ordering (2026-12-19).** Design: [`docs/design/shop-i18n.md`](design/shop-i18n.md).
    - **One typed catalog** (`ShopMessages` in `@talajs/contracts/i18n`) for the widget, the checkout and status pages, the online order and sign-in emails, and the shop API's texts. Messages are functions; plurals go through `Intl.PluralRules`.
    - **Languages are packs** the business adds; Tala ships English only. Fallback is key by key: `es-SV`, then `es`, then English.
    - **Which language:** the widget uses its `lang` attribute or `<html lang>`; the pages use the order's language, then `?lang=`, then the browser's. The order and the sign-in request store the locale, and their emails follow it.
    - **API errors** keep their English `message` and add `messageCode` and `messageValues`; the clients translate.
    - **Not yet:** menu translations, and the admin and register screens.
25. **Theming the shop, and payment checks that don't close it (2026-12-20).** Design: [`docs/design/shop-theming.md`](design/shop-theming.md).
    - **Tokens:** every color, radius, border, shadow and font in `<tala-shop>` is a `--tala-*` custom property, defaulting to the old look; a test fails on hard-coded ones. `::part()` names cover the rest. Both are a stable API.
    - **Logo, prices, layout, title:** the logo shows whole unless the channel's `logoShape` is `circle`; `prices="plain"` drops the currency from menu prices only; the panel sizes to its content; no picture box without pictures; the title is the display name, else the business (plus the store when there are several).
    - **Checkout pages** map the same tokens onto shadcn's variables, wear the order's channel colors, and take a site's stylesheet through `serveCheckout({ styles })`.
    - **Payment checks:** a module's "ready" answer is cached 60 s per tenant (other answers are asked again each time), and a check that fails or takes over 3 s keeps the last answer (logged). Only a definite "not set up" closes the shop; paying checks again and fails with `error.payOptionGone`.
26. **CPU per request on Workers (2026-12-24).** Design: [`docs/design/worker-cpu.md`](design/worker-cpu.md).
    - **Shared client:** `createDb()` keeps one Prisma client per isolate (per URL and driver), because building one (parsing the schema in Prisma's WebAssembly compiler, an empty plan cache) was most of every request's CPU. Each `TalaDb` keeps its own connection, opened on its first query and found through `AsyncLocalStorage`; `run()` makes it current for transactions. `reuse: false` restores a client per call.
    - **Shop menu:** kept in isolate memory up to 15 s, dropped on any write for the business in that isolate, only while the shop takes orders, with an `ETag`. A malformed shop key is turned away without a lookup.
    - **Polling:** the register's Online button polls every 60 s while hidden. An `ETag` on the orders list is left until production numbers are in (it needs an `updated_at` on orders).
    - **Guard:** tests that requests turned away, preflights and cached menus do no database work; no CPU budget in CI (workerd doesn't expose CPU time, and runner CPU is too noisy).
27. **Test and production tax documents stay apart (2026-12-31).** Design: [`docs/design/dte.md`](design/dte.md), "Test and production".
    - A document belongs to the environment that issued it, and is sent, changed, counted and exported only there. One module holds the rule, for every path and every adapter.
    - The change to production closes waiting test documents (new final status `CLOSED`) instead of sending or deleting them. The change back to test is refused while production documents wait.
    - Each environment has its own numbers. Production keeps the counters it has; a business that only tested starts production at 1.
28. **A page where customers download their tax document (2026-12-31).** Design: [`docs/design/dte.md`](design/dte.md), "The customer's page".
    - Each sale with a tax document gets a private link: a random token on the order, with no end date. A manager can replace it; the old one is then unknown.
    - The API serves the page as HTML without script, so every deployment gets it with the upgrade. Personal data is only in the PDF and the JSON.
    - The receipt shows two codes: the page first, the authority's lookup second. The stamp says "Pendiente" at the sale, and the page shows it later.
11. **MCP server for merchants (2026-11-29).** A new, optional `@talajs/mcp` lets people manage their business from Claude (custom connectors) and other MCP clients, as themselves. Design: [`docs/design/mcp.md`](design/mcp.md).
    - **Sign-in:** OAuth 2.1 through `@talajs/auth`, on `@better-auth/oauth-provider`. No API keys.
    - **Scope of a connection:** each one is bound to one business and to the person's current role. Tools call the REST API in-process as the person, so there's no second permission system.
    - **Writes (from 0.2.2):** proposals the person confirms in the chat by default. A business can require approval in the admin instead.
    - **SDK:** the MCP SDK v1 (protocol 2025-11-25) until Claude supports the 2026-07-28 revision.
    - **Releases:** three patches. 0.2.1 connect and read; 0.2.2 write; 0.2.3 the owner's view of all connections.

### M2 results (2026-11-19)

- `createTalaApp({ db, auth })` is a mountable Hono/OpenAPI app with an OpenAPI 3.1 document. There are auth adapters for Cloudflare Access, OIDC and service tokens. Tenant middleware turns a membership into a tenant-scoped context, with roles `OWNER`, `MANAGER` and `STAFF`, plus store-restricted members.
- REST resources: tenants and memberships; stores and per-store item settings; tax rates; categories (rejecting parent cycles); items with variants, categories and modifier groups; modifier groups and modifiers; stock levels with atomic adjustments and a ledger; customers with tags, notes and order history.
- Catalog writes bump `version` and append to `change_log` in the same transaction, ready for the M5 terminal pull feed.
- Every response is validated against its contract schema at runtime.
- Tests: 41 API tests run in workerd against Postgres, using real signed JWTs, and cover roles, tenant isolation, cross-tenant references and concurrency. Three deliberate breakages were each caught by the suite: role checks, tenant scoping and the stock floor.
- **Bug found and fixed:** `uuidv7()` wasn't monotonic within a millisecond, so "order by id" wasn't creation order. It now uses RFC 9562's counter method and survives clock steps. Nested variants and modifiers also default `sortOrder` to their position in the request.
- The example worker mounts the API at `/tala`. Deploy bundle: 1.55 MiB gzip.
- Still undeployed: a real deploy needs a Cloudflare account, a Hyperdrive config id and an Access application.

### M3 results (2026-11-19)

- `/orders`: open an order or tab (optionally with lines), add lines, void a line, void the order, take a cash payment, complete. Lists filter by store, status, tab and customer. Orders get a per-store number handed out under the store's row lock.
- **Line snapshots:** item and variant name, unit price (after the store's price override), modifier names and deltas, and the tax rate are copied onto the line, so later catalog edits don't change past orders. Custom open-price lines (no variant) are supported. Modifier choices are checked against each group's min/max. Archived items, and items marked unavailable in the store, are refused with `item_unavailable`.
- **Pricing** runs through the shared `priceOrder` in `@talajs/contracts` after every change; voided lines count as zero but keep their amount for history.
- **Stock** is taken when a line is added (a tab's drink is already poured), with the §2.4 conditional decrement and a `SALE` ledger row per line. Voids put it back as `VOID` rows, based on what the line actually took. All-or-nothing per request.
- **Concurrency:** every mutation first bumps the order's `version` with a single conditional `UPDATE`, which takes the row lock and makes `expectedVersion` checks race-free. Stock rows are locked afterwards in id order, so orders can't deadlock each other.
- **Retries:** repeating a create with the same order id, or a payment with the same payment id, returns the existing record with 200.
- **Rules:** a line void that would leave the order overpaid is refused, as is voiding an order with a successful payment (refunds arrive in M4). Completing needs at least one live line and no balance due (`balance_due`). Who opened, completed and voided an order, and who added and voided each line, is recorded (new columns folded into the unreleased `0001_init`).
- **Payments:** cash only for now (applied amount ≤ balance due, plus tip). Card and crypto return 422 until the M4 adapters.
- Tests: 16 new API tests, including 12 parallel orders against 5 croissants (exactly 5 succeed, stock ends at 0, 5 `SALE` rows, distinct numbers) and two registers editing one tab. Three deliberate breakages (stock guard, version check, restock) were each caught. Bundle: 1.56 MiB gzip.
- **Known limitations, to revisit:**
  - A variant or modifier links to one stock level, and stock levels belong to one store. Sales in other stores therefore don't draw down stock. Multi-store stock needs a per-store link table.
  - A store's price override is per item, so it replaces the price of every variant of that item in that store.
  - Discounts aren't modelled yet (`discountMinor` stays 0).

### M4 results (2026-11-19)

- **Refunds** (`POST /orders/{id}/refunds`, managers only) cover part or all of a successful payment, on an open or completed order, and are capped at what's left of it.
  - Named lines can have their stock put back. Restocking uses each line's *net* stock movements, so refunding or voiding a line twice never restocks twice.
  - `paidMinor` is now net of refunds. `refundedMinor`, `refunds[]` and `receiptSentAt` are on the order, and `balanceDueMinor` only applies while the order is open.
  - An open order whose payments are fully refunded can be voided.
- **Payment adapters:** `PaymentAdapter { id, methods, charge, refund }` passed to `createTalaApp({ payments })`, with cash built in.
  - A non-cash payment is first recorded `PENDING`, which reserves its amount against the balance.
  - The adapter is then called outside any transaction, and the outcome is stored under the order lock.
  - Processor errors become `FAILED` payments.
  - No card or crypto adapter ships (§7.7). Only synchronous outcomes are supported; webhook-settled processors need the provider-event pipeline, which comes with the first such adapter.
- **Outbox and queue:**
  - A new `domain_event` table (folded into the unreleased `0001_init`) is written in the same transaction as the change.
  - The ids are queued after a successful response.
  - `createTalaConsumer` loads each event and skips it if it's missing (rolled back) or already processed. It then sends receipts, calls `hooks.onEvent` and marks the event processed. Failures record `attempts` and `last_error` and retry with backoff.
  - `redeliverEvents` (cron) re-queues stragglers.
- **Receipts:** a Resend `Mailer` (`@talajs/api/email/resend`, plain `fetch`) and a built-in HTML/text receipt that escapes snapshot text.
  - A receipt is sent once per order: `receipt_sent_at` records it, and Resend's `Idempotency-Key` (`tala-receipt/<orderId>`) covers a crash in between.
  - `render` can be overridden, and the mailer can be `null` to turn receipts off.
- The example worker wires the producer, consumer, dead-letter queue and a 10-minute cron. `RESEND_API_KEY` is optional.
- `legacy/api` is deleted. `legacy/common` and `schema.gql` stay as reference for the M6 admin port.
- **Tests:** 13 new (70 API tests in all), covering cash and adapter refunds, declines, processor errors, the outbox, redelivery, the consumer (once-only receipt, hook retry, ghost and malformed messages) and the Resend request format.
  - Of four deliberate breakages, three were caught: net restock, the processed-event skip and the refund cap.
  - The fourth (queueing events from a failed request) wasn't. No current endpoint writes an event and then fails, so that guard is defensive.
- Bundle: 1.56 MiB gzip.

### M5 results (2026-11-19)

- **Terminals:** managers create a terminal per store (with a short `code` for offline order numbers) and get a one-time pairing code.
  - The code is 10 characters from an unambiguous alphabet, about 49 bits. It's hashed, expires after 15 minutes and works once.
  - `POST /v1/terminal/pair` is the one unauthenticated route and exchanges the code for an opaque `tala_t_…` token, of which only the SHA-256 is stored.
  - Terminal tokens are checked before the configured auth adapters. A terminal is `STAFF` in its own store and tenant, and `lastSeenAt` is refreshed at most once a minute.
  - Re-pairing issues a new code; the old token works until the code is used. Revocation is permanent and immediate.
- **Push** applies mutations in order, each in its own transaction.
  - The `sync_mutation` row is inserted first in the same transaction, so a mutation is applied exactly once even when two pushes of the same batch race.
  - Six mutation types (open, add_lines, void_line, pay, complete, void). Results are `APPLIED`, `DUPLICATE` (with the original status), `CONFLICT` or `REJECTED`. All four are final, so the register can always drop the mutation from its outbox.
  - Offline sales are facts: stock may go below zero (`NEGATIVE_STOCK` review), the charged price is kept (a `price_mismatch` review if it differs from the catalog), and double cash payments are recorded (`PAYMENT_MISMATCH` review).
  - Voids with a stale `baseVersion`, and edits to closed orders, become conflicts; nothing is lost, because the payload goes into a review item.
- **Pull** returns each changed entity's current state, collapsed per entity and filtered to the terminal's store.
  - `change_log` gained `store_id` and a `txid xid8` column (`pg_current_xact_id()`), folded into the unreleased `0001_init`.
  - The feed pages by `(txid, seq)` and only reads rows older than the oldest running write transaction (`pg_snapshot_xmin`). That closes the "a lower seq commits after a reader moved past it" gap noted in M2: a slow transaction delays the feed instead of being skipped.
  - The trade-off: any long-running write transaction in the database delays every tenant's feed until it ends.
- **Review queue:** list, get, and resolve or dismiss, for managers with access to all stores.
- `docs/sync-protocol.md` documents pairing, the mutation types, push results, conflict rules, pull and a recommended register loop.
- **Tests:** a 12-test fake-terminal suite, including:
  - pairing, expiry, rotation and revocation
  - terminal scope
  - an offline sale pushed twice (one order) and the same batch pushed twice concurrently (each mutation applied once)
  - negative stock, price drift, rejections not blocking the rest, a stale tab void becoming a review item, double cash payments
  - a full and an incremental pull
  - a slow transaction committing behind a later change
- Four deliberate breakages (the xmin guard, `baseVersion`, forced stock, store filtering) were each caught.
- Bundle: 1.57 MiB gzip.
- **Not yet:** pull loads each entity separately (N+1), which is fine for a café catalog but could be batched later. Pairing has no built-in rate limit; the code space and 15-minute TTL make guessing impractical, and a Cloudflare rate-limiting rule can be added on top (§8).

### M6 results (2026-11-22)

- **`@talajs/admin`:** a React 19 + shadcn/ui app, built once and configured at runtime via `tala-admin.json`, with auth modes `access`, `oidc` (PKCE via `oauth4webapi`) and `token`.
  - **Screens:** overview; a web register (item grid, size and modifier picker enforcing group rules, client-side totals with the shared `priceOrder`, cash with change, open tab, add to an existing order); orders and tabs with voids, payments, completing, refunds and editing; customers with notes, tags and history; items, categories, modifier groups and tax rates; inventory with adjustments and history; stores with per-store availability and price overrides; registers (pairing codes, re-pair, revoke); the review queue; and the team.
  - Navigation and actions follow the member's role and store access. Screens are lazy-loaded; the entry chunk is about 150 kB gzipped.
- **`serveAdmin()`** serves `dist/` from Workers static assets under any base path. It rewrites `<base href>`, answers `tala-admin.json` from the Worker's env, falls back to the shell for in-app routes and 404s missing files.
  - Requests to the assets binding are built fresh. Forwarding the incoming request made the binding answer 404 when called from a Worker behind the asset router; the example tests caught this.
- The example worker serves the admin at `/admin` (`run_worker_first`), with `ADMIN_AUTH_MODE` choosing the sign-in mode.
- **Verified in a browser** (headless Chrome against `wrangler dev` and a local database):
  - every screen renders with no console errors or failed requests;
  - a register sale (two items, charge, cash with change, auto-complete) completes the order.
  - This run found and fixed two endpoints that return `{ data: [...] }` where the admin expected arrays (tags and store items), and a missing lazy-route fallback.
- **Tests:** 7 admin unit tests (money parsing, `serveAdmin`) and 3 example tests for the mounted admin. The workspace total is 137.
- `legacy/` (Vue admin, shared helpers, GraphQL schema) is deleted.
- **Not covered by automated tests:** the UI itself (no component or end-to-end suite yet). Playwright against `wrangler dev` would be the natural next step.

### M7 preparation (2026-11-22)

- **Scope:** npm `@talajs` (§7.1, §7.9).
- **Package metadata:** every package gets `publishConfig.access: public`, `homepage`, `bugs`, `keywords`, `engines`, a LICENSE copy, and a README (new for contracts). The admin package no longer ships the dev `tala-admin.json`.
- **Release tooling:**
  - `.changeset/first-release.md` bumps all four packages to 0.1.0 (fixed mode).
  - `scripts/publish.mjs` packs each package with pnpm, so `workspace:*` becomes real versions, publishes with the npm CLI (trusted publishing and provenance) in dependency order, skips versions already on npm, and prints `New tag:` lines for changesets.
  - `.github/workflows/release.yml` (changesets/action) opens the version PR and publishes on merge.
  - `RELEASING.md` covers the one-time setup.
- **Verified as an outside consumer**, without publishing: the four packed tarballs were installed into a fresh project outside the workspace.
  - The README's usage example typechecks with TypeScript 5.9 against the published `.d.ts`, and a deliberate type error is caught.
  - wrangler bundles it (1.56 MiB gzip).
  - The packaged `tala-db` CLI reads migration status.
  - Under `wrangler dev`, the API (56 OpenAPI paths), tenant creation and the admin at `/admin/` all work.
  - One consumer caveat, documented: with `@cloudflare/workers-types` and `skipLibCheck: false`, `@types/pg` pulls in `@types/node` and the globals clash. Use `wrangler types` (Cloudflare's current recommendation) or `skipLibCheck`.
- `docs/adapters.md` documents the auth, payment, mailer and event-hook interfaces.

### Built-in sign-in results (2026-11-24)

- **Spike (go).** Better Auth 1.7.27 runs in workerd with Tala's own Prisma client. A fresh Better Auth instance is created per request, the pattern Tala needs, with no hangs.
  - Through Hyperdrive and node-postgres: password sign-up, sign-in and get-session, plus magic link.
  - The AsyncLocalStorage fallback wasn't needed.
  - Costs: password sign-in about 90 ms, almost all scrypt CPU, which confirms decision 10's Workers Paid note. Magic-link request and verify take 12–37 ms.
  - Better Auth adds about 330 KiB gzip to a Worker.
  - The Neon driver is not yet exercised (no Neon project, §8). It sits below Prisma, so Better Auth sees the same client.
- **Migration `0002_better_auth`:**
  - `tala_auth` user, session, account, verification and rate_limit tables;
  - `tala.invitation`, with a partial unique index for one pending invite per email;
  - `tala.audit_log`;
  - membership `email`, `display_name`, `pin_digest` and `pin_set_at`;
  - terminal `pin_failures` and `pin_locked_until`; tenant `pin_length`;
  - a backfill of `staff` rows into the change feed for existing members.
- **`@talajs/api`:**
  - `Identity` gains `email`, `emailVerified` and `name`.
  - Invitation endpoints:
    - create, list, re-send (new token), revoke;
    - an unauthenticated preview, rate limited per IP;
    - accept, which requires the verified email to match and is single use under races.
  - PIN endpoints: set and clear, plus `/sync/pin` with a 5-strike, 15-minute lock per register.
  - The sync `staff` entity and `actorMembershipId` attribution.
  - `allowSelfServeTenants`, `PATCH` on the tenant (name, PIN length), the audit log, and `consumeRateLimit`.
  - Managers may now list members and invite staff to their own stores.
- **Deviations from the design doc:**
  - PINs are stored as `sha256(membershipId:pin)`, not PBKDF2. No hashing cost protects a 4–6 digit space, and the online check runs against every candidate member, so CPU matters on Workers Free.
  - The lockout counts per register, on the terminal row.
  - The admin calls Better Auth's endpoints with `fetch` instead of its React client, which keeps the bundle and dependency list small.
- **Admin:**
  - The `better-auth` mode, with sign-in, accept-invite with sign-up, forgot and reset password.
  - An account page: name, PIN, password, sessions, sign out everywhere.
  - Invitations on the Team page, a business switcher, and self-serve "create a business".
- **Example Worker:**
  - Merchants use Better Auth on the public host, operators use Access on `OPERATOR_HOST`.
  - A console mailer for local development.
  - An end-to-end test through the Worker's own export: invite, magic link, accept.
- **Tests:** contracts 20, db 18, api 94, auth 11, admin 7, example 11.

### MCP, phase 1 results (2026-11-29)

Design: [`docs/design/mcp.md`](design/mcp.md). Guide: [`docs/mcp.md`](mcp.md).

- **Spike: go.**
  - `@better-auth/oauth-provider` 1.7.27 (matching the pinned Better Auth, so no upgrade) runs in workerd on Tala's Prisma client, with Tala's model names.
  - The flow works end to end: registration, PKCE, sign-in redirect, business choice, consent, token, rotation and reuse detection.
  - The MCP SDK v1 (1.32.2) runs stateless in workerd and negotiates protocol 2025-11-25, the newest Claude's connectors document.
- **Built:**
  - `createTalaAuth({ oauth })` with opaque 15-minute access tokens and 30-day rotating refresh tokens, bound to the MCP URL and one business;
  - `@talajs/mcp`, with twelve read tools that call the REST API in-process as the person;
  - `talaWellKnown`, `cleanupOAuthClients`;
  - the reports `sales` and `modifier-usage`, and `?q=` name search;
  - the admin's sign-in, business and consent screens, and Connected apps with Disconnect.
- **Verified:**
  - in workerd (auth 18 tests, mcp 6, plus an example test that walks the full Claude-style connection through the Worker's export);
  - against `wrangler dev` over HTTP with headless Chrome (business picker, consent, callback with `iss`, token) and the MCP SDK client answering "how many espresso beans?";
  - Disconnect from the account page ending the connection.
- **Bundle:** the example Worker (API, sign-in, MCP, admin server) is 2.13 MiB gzip, within Workers Free's 3 MiB, but the remaining headroom is under 1 MiB.
- **Next:** 0.2.2 (proposals and write tools), then 0.2.3 (owner's view of every connection).

### MCP, phase 2 results (2026-11-29)

- **Proposals:**
  - one operation per proposal (16 operations covering stock, items, variants, modifier groups, options and categories);
  - validated with the REST contracts and applied through the same domain functions;
  - guarded by a fingerprint of the target's state, idempotent, and audited.
- **Admin approval mode:** only the author, signed in as themselves, can approve; delegated identities are refused.
- **Seven MCP write tools**, listed only for the role and scope that allow them.
- **Admin:** Assistant changes (list, approve page, owner setting) and Activity (the audit log).
- **Verified:**
  - in workerd: api 103 tests, mcp 9, and the example's Claude-style run now proposes and applies an option;
  - in headless Chrome against `wrangler dev`: turning on admin approval, a proposal's page with its diff, Approve, apply, and the Activity entries.
- **Found and documented (not new):** Prisma 7's Postgres adapters send and read timestamps as UTC without an offset, so databases whose sessions aren't UTC store them shifted.
  - Neon and most hosted Postgres default to UTC.
  - Test databases are now pinned to UTC, and `tala-db migrate` warns about any other zone.
  - A connection-level fix (forcing UTC per session) is left open: it needs checking against Hyperdrive's pooling.

### MCP, phase 3 results (2026-11-29)

- 0.2.1 shipped phases 1 and 2 together (connect, read, proposals).
- **Phase 3, the owner's view:**
  - `GET` and `DELETE /v1/tenants/{id}/connections` (owners), with every query filtered on the grant's business;
  - `connection.created` (on consent) and `connection.revoked` (by the owner or the person) in the audit log;
  - a Connected apps section on the Team page, and the labels in Activity.
- **Verified in workerd:** an owner lists and disconnects a manager's Claude connection, the token dies at once, the manager stays a member, and another business can't touch it.

### Payments results (2026-11-30)

- **Spike: go.** Inside workerd with viem, on a fork of Base Sepolia, a customer with no ETH signed an authorization, the operator relayed it (about 103k gas), the café received exactly the amount, and a replay was refused. viem adds about 170 KiB gzip; the example Worker is 2.32 MiB gzip.
- **Built:**
  - the async payment core and payment modules in `@talajs/api`, with migration `0005`;
  - `@talajs/usdc`;
  - in the admin: the Payments page, the register's "How is the customer paying?" and QR checkout, the public `/pay/:token` page (now its own small page, `serveCheckout`), and refund failures with their reason.
- **Verified:**
  - in workerd: api 107 tests (with a fake checkout adapter); usdc 3 end to end through the API against a local anvil chain and an EIP-3009 test token;
  - in headless Chrome against `wrangler dev` and a Base Sepolia fork (the real USDC contract), with a scripted EIP-1193 wallet: set up, "Needs funds" then "Ready", charge a latte, scan, sign, paid with no customer ETH, the order completes, a refund fails for lack of float with the exact message, then succeeds after funding.
- **Fixed during verification:**
  - Charge skipped USDC while the modules were still loading;
  - the checkout poll stopped while the register tab was in the background;
  - wrangler only loads declared variables from `.dev.vars`, so `BASE_RPC_URL` must be declared.
- **CI** installs Foundry (`foundry-rs/foundry-toolchain`) for the USDC tests.

### Staff and time clock, phase 1 results (2026-12-01)

- **Built:**
  - migration `0006`: staff profiles (with pay rate history), clock events, shifts, timecards, the tenant's pay period settings and the store's day cut-off; PINs moved off memberships;
  - the API: staff profiles and PINs, the web clock (`POST /clock`) and the sync mutation `clock.event`, shifts and flags, corrections, approval and reopen, the CSV export, `GET /shifts`, and `timecard.correct` proposals;
  - MCP: `who_is_working`, `list_shifts`, `hours_summary`, `propose_timecard_correction`;
  - the admin: Staff, Timecards, My hours, the register's Clock in/out with a PIN pad, and the store's day cut-off.
- **Verified:** api 119 tests and mcp 11 in workerd (including an overnight shift in America/El_Salvador, offline punches and attribution, corrections, approval locks and CSV totals); in headless Chrome against `wrangler dev`: add a person, set a PIN, clock in at the register, sell (attributed), a wrong PIN, fix a forgotten clock-out, approve, export.
- **Fixed during verification:** a timecard listed punches from other periods; a forgotten clock-out also flagged the person's next shift as overlapping; "approve all" included people who hadn't worked.

### Register phase 1 results (2026-12-01)

- **Built:** `@talajs/ui` (shared design system), `@talajs/register` (item grid with deliberate taps and Undo, item sheet, cart column or bottom bar, tabs, split tender, receipt), the admin's Register on it with counter mode and a wake lock, favourites from the last 30 days, and external card payments in the API (migration `0007`).
- **Verified:** register 9 component tests in Chromium at 390×844 and 1280×800 (the total stays on screen with the items scrolled; a scroll or long press that starts on a tile never adds; required modifiers block Add; every control is at least 44px; split cash and card; tabs); api 120 tests; screenshots before and after against `wrangler dev`.
- **Fixed during verification:** the Undo notice covered the total and Charge (notices now go to the top); sonner's Undo button was under 44px; receipts named the size of single-size items.

### Payment types results (2026-12-02)

- **Asked for:** the cashier picks how the customer pays, and cash, the card terminal and the payment modules are told apart.
- **Built:** payment types per business (migration `0008`; every business starts with "Card"), recorded as external payments with an optional or required reference; a `label` on every payment; the sales report by payment method has one line per type, module and cash; the register offers the business's types after Cash; the admin manages them under Payments.
- **Verified:** api 124 tests (types, reference rule, archived types, older registers filed under "Card", report lines); register 9 browser tests (a business without a card terminal, a transfer that requires its reference).

### Wompi results (2026-12-01)

- **Researched** Wompi El Salvador's API (docs.wompi.sv): OAuth client credentials (App ID, API Secret) at `id.wompi.sv`; payment links (`POST /EnlacePago`, amounts in dollars, a per-link webhook URL); `GET /EnlacePago/{id}` lists its transactions; webhooks signed with HMAC-SHA256 of the raw body under the API Secret (`wompi_hash`); test mode per business; **no refund API**.
- **Built:** the hosted-checkout hooks in the payment core (`check`, `cancel`, `webhook`, optional `submit` and `refund`), the webhook route, register polling, confirm by hand, late payments to review; `@talajs/wompi`; the admin's Wompi card, provider-neutral QR dialog and refund guidance; the example Worker wired with a mock switch.
- **Verified:** wompi 10 tests through the API against an in-memory Wompi (link body, signed and forged webhooks, amounts not trusted from the webhook, declines, cancel and expiry close the link, late payment to review, confirm by hand, refunds recorded, mock mode); api 120 tests.

---

## 8. Open items for the maintainer

Things only the maintainer can do. Updated at each milestone; tick them off here.

**Before the first deploy**
- [ ] Cloudflare account; create a Hyperdrive config (`wrangler hyperdrive create`) and put its id in `examples/worker/wrangler.jsonc`.
- [ ] Merchant sign-in (§7.10): set `PUBLIC_ORIGIN` and `AUTH_FROM`; `wrangler secret put BETTER_AUTH_SECRET` (`openssl rand -base64 32`). It needs email to work at all, so the Resend item below becomes required.
- [ ] Operators: route a second hostname (`OPERATOR_HOST`) to the Worker and put a Cloudflare Access application on **that hostname only**; set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. Access must not cover the public hostname's `/admin` or `/tala`, or merchants can't reach the sign-in screen.
- [ ] `wrangler secret put TALA_SERVICE_TOKEN` (at least 32 random characters).
- [ ] The first owner: create the business with the service token and invite its owner by email (see `packages/auth/README.md`, "Setup").
- [ ] Queues: `wrangler queues create tala-events` and `wrangler queues create tala-events-dlq`.
- [ ] Run `tala-db migrate` against the production database (direct connection).

**Item pictures (§7.19)**
- [ ] `wrangler r2 bucket create tala-images` (the binding is already in `examples/worker/wrangler.jsonc`), then `tala-db migrate` (migration `0021`).
- [ ] Turn on Images → Transformations for the account. On the free plan new sizes fail past 5,000 a month (originals are served instead); the paid plan bills $0.50 per 1,000 past 5,000.

**Email (required for sign-in; also sends receipts)**
- [ ] Verify a sending domain in Resend; set `AUTH_FROM` and `RECEIPTS_FROM`, and `wrangler secret put RESEND_API_KEY`.

**Before 0.1.0 (M7)**
- [x] Claim the npm org: `@talajs` (2026-11-22; `@tala` was taken).
- [x] Public repository: `NovaDovaDao/talajs` (2026-11-23), with a fresh history.
- [x] Push the initial commit to `NovaDovaDao/talajs` (2026-11-23).
- [x] First publish: 0.1.0 of all four packages, from the maintainer's machine (2026-11-24; no provenance on this version).
- [x] npm trusted publishing for the four packages (2026-11-24; 0.1.1 was published by GitHub Actions with provenance). The trusted publisher's Environment field must be empty.

**Tax documents and El Salvador's DTE (next release)**
- [ ] Request access to Hacienda's **test environment** (factura.gob.sv, *Manual de usuario para la Solicitud de Ingreso al ambiente para pruebas*); get the API password and the signing certificate (`.crt`) with its private-key password (*Manual de acreditamiento*).
- [ ] Collect the café's issuer details as registered (NIT, NRC, legal and trade names, activity code, address with department, municipality and district codes), its establishment and point-of-sale codes, and the responsible person for events.
- [ ] After deploying: `tala-db migrate` (migrations `0009` and `0010`); set the store to "prices include tax" and the IVA rate to 13%.
- [ ] Settings → Tax documents: connect in the test environment, enter the codes, **Check connection**, sell a test latte, and check its stamp in Hacienda's public lookup (the receipt's QR code).
- [ ] Hacienda's minimum test transmissions before production: 90 *facturas*, 75 *comprobantes de crédito fiscal*, 5 invalidations, 5 contingency events. Then switch the account to production.
- [ ] Hacienda asks for infrastructure in jurisdictions with extradition and legal-assistance treaties with El Salvador: check the database's region.
- [ ] `@talajs/dte-sv` is a new package: first publish by hand, then its trusted publisher (RELEASING.md, "Adding a package").
- [ ] Rotate the npm token in `~/.npmrc`: it was printed into a Claude session on 2026-12-03.

**The customer's tax document page (§7.28)**
- [ ] `tala-db migrate` (migration `0028`), then deploy.
- [ ] Set `documents.url` in `createTalaApp` (the example worker does) to one permanent HTTPS address, outside Cloudflare Access. It goes on receipts.
- [ ] Look at the log settings: turn `invocation_logs` off if Workers Logs are on, and check Logpush and anything else that records URLs (`packages/api/README.md`, "The customer's tax document page").
- [ ] Scan both codes of a receipt with an iPhone and an Android phone.

**Test and production tax documents (§7.27)**
- [ ] In this order: `tala-db migrate` (migration `0027`), deploy, and only then change an account to production. The release before can't read a closed document.
- [ ] Before you change an account to production, type the production API password and certificate in the same dialog: the account otherwise keeps the test ones.

**CPU per request (§7.26)**
- [ ] After deploying 0.22 to the café: `wrangler tail` (or Workers analytics) for a day, and compare CPU per request with the 0.21 numbers in the design doc. If authenticated lists are still over 10 ms on the free plan, decide between Workers Paid ($5/month) and the orders-list `ETag`.

**Online ordering, release 2 (§7.22)**
- [ ] After deploying: `tala-db migrate` (migration `0024`).
- [ ] Pass `shopAccounts: { mailer }` to `createTalaApp` (the example worker does) so customers can sign in. Check the sign-in email arrives and isn't marked as spam.

**Theming the shop (§7.25)**
- [ ] Once `feat/shop-theming` is merged (a manual workflow only shows up once it's on `main`): Actions → **Visual references** → Run workflow. Download the `visual-references` artifact, look at the images, unzip it over `packages/admin/src/` and commit. Until then CI skips the visual snapshots.
- [ ] For the café's site: set its tokens on `tala-shop` (see "Theming" in the admin README), `prices="plain"` if its menu prints prices that way, and its display name in the channel. For the checkout pages, serve the same tokens on `:root` in a stylesheet and pass it to `serveCheckout({ styles })`.
- [ ] If its logo is made to be cropped round, turn on "The logo fills the circle" in the channel.

**Languages for online ordering (§7.24)**
- [ ] After deploying: `tala-db migrate` (migration `0026`).
- [ ] For a café that serves Spanish: proofread `packages/admin/src/shop/locales/es.ts` (or write its own pack), serve it as a script, and pass it to `serveCheckout({ locales })`, `createTalaApp({ shopAccounts: { locales } })` and `createTalaConsumer({ orders: { locales } })`, and register it on the website next to `shop.js`.
- [ ] Each store's page: choose how many days ahead it takes orders, and the tips to offer (for example 10, 15, 20), or leave tips empty.
- [ ] For a partner: Online channels → New channel, with its name, colors, logo and website. Send them the snippet, their key and `docs/shop-api.md`.
- [ ] Ask the accountant how a tip paid online should appear on the tax document (today it's on the payment, as at the register).

**Online ordering (§7.21)**
- [ ] After deploying: `tala-db migrate` (migration `0023`).
- [ ] Add `sweepOnlineOrders` to the Cron Trigger next to `sweepCheckouts`, and `orders: { mailer }` to `createTalaConsumer` (the example worker does both).
- [ ] Each store's page: set the online pickup hours and preparation time, then turn online orders on.
- [ ] Online channels → New channel → Embed: paste the snippet into the café's website. Place a test order paid with USDC and pick it up at the register.
- [ ] Decide which items go online (the channel's allow list), and whether a partner should get its own channel in release 2.

**Loyalty points (§7.20)**
- [ ] After deploying: `tala-db migrate` (migration `0022`).
- [ ] Customers → Loyalty: choose the rates (10 points per $1 and 200 points for $1 off, 5% back, by default), then turn it on.
- [ ] Ask the accountant how points spent should appear on the tax document. Today they're an order-wide discount, shown as `montoDescu` on each line like any other discount.

**Promotions (0.9.0)**
- [ ] After deploying: `tala-db migrate` (migrations `0014`, `0015` and `0016`).
- [ ] Promotions → "Discounts at the register": set the staff limit (10% by default) and the reasons your staff pick from.
- [ ] Ask the accountant to confirm how a free item is invoiced: the line at its price with a 100% `montoDescu` (consumer and tax-credit invoices). Then sell one in Hacienda's test environment and check it in the public lookup.
- [ ] Promotions → New promotion: "Free espresso with USDC", paid with USDC, free item Espresso. Check the item has no required choices (it can't be given away otherwise).
- [ ] Try it at the register: an order with a croissant, pay with USDC; the dialog shows the free espresso before the QR code.

**Payment types (0.6.0)**
- [ ] After deploying: `tala-db migrate` (migration `0008`). Every business gets "Card"; past card-terminal payments are filed under it.
- [ ] Check Payments → At the register: rename "Card" if the café calls it something else, or turn on "Reference required" when you want approval codes.

**Wompi (released in 0.5.0)**
- [ ] `@talajs/wompi` is a new package: its first publish is manual, then add its trusted publisher (RELEASING.md, "Adding a package").
- [ ] Create a business in the Wompi panel (it starts in development: test payments), copy its App ID and API Secret into Tala under Payments → Wompi, and pay a test latte with a phone. CVV `111` declines.
- [ ] Check the first real webhook arrives (Wompi must reach `https://<host>/tala/v1/webhooks/wompi`), and that the `wompi_hash` header survives anything in front of the Worker.
- [ ] Pass the payment adapters to `sweepCheckouts` in your own Worker (the example does).
- [ ] When ready, switch the business to production in the Wompi panel.

**Register (0.5.0)**
- [ ] After deploying: `tala-db migrate` (migration `0007`).
- [ ] Try it on the counter tablet: Register → counter mode (the expand button), sell, split a bill between cash and your card terminal. Report anything awkward to the touch.
- [ ] Attach the before and after screenshots to the PR (`~/dev/intermezzo/talajs-register-screenshots/`).

**Staff and time clock (0.4.0)**
- [ ] After deploying: `tala-db migrate` (migration `0006`). Everyone who had a register PIN must set it again (Your account), or a manager sets it on the Staff page. Paired registers need an update for the new `staff` ids and `actorStaffId` (sync protocol §6).
- [ ] On the Staff page: add the people who work shifts (or check the ones the migration created), set PINs, and as owner the pay period, its start day and pay rates.
- [ ] If a store's day doesn't end at 04:00, set its business day end (Stores → Edit).

**Payments (0.3.0)**
- [ ] `@talajs/usdc` is a new package: its first publish is manual, as with `auth` and `mcp` (published last; see RELEASING.md, "Adding a package"), then add its trusted publisher.
- [ ] `wrangler secret put TALA_ENCRYPTION_KEY` (`openssl rand -base64 32`), and keep a copy somewhere safe.
- [ ] Try it on testnet first: leave `USDC_NETWORK` as `base-sepolia`, set up Payments with a test wallet, fund the operator wallet from a Base Sepolia faucet (ETH) and Circle's faucet (USDC), and pay a latte with Coinbase Wallet or MetaMask on a phone. That's the one step I couldn't do: real wallet apps.
- [ ] For real money: set `USDC_NETWORK` to `base`, optionally `BASE_RPC_URL` (Alchemy or QuickNode), set up Payments with the café's wallet, and send the operator wallet a few dollars of ETH on Base and some USDC for refunds.
- [ ] Ask an accountant how to book USDC sales: as USD at 1:1, and whether anything beyond USD books applies.
- [ ] Wompi (cards), when wanted: the café needs a Wompi account (payouts go to Banco Agrícola).

**MCP (0.2.2)**
- [ ] Check your production database's time zone: `SHOW timezone;` should be UTC (Neon is). If not, `ALTER DATABASE <db> SET timezone TO 'UTC'` (see the `@talajs/db` README). `tala-db migrate` warns about it.
- [ ] Decide per business whether assistant changes need approval in Tala (Assistant changes → Require approval in Tala; owners only). Off by default.

**MCP (0.2.1)**
- [ ] `@talajs/mcp` is a new package: as with `@talajs/auth`, CI publishes the others and then fails on it. Pull `main`, `npm login`, `pnpm release`, then add its trusted publisher (see RELEASING.md, "Adding a package").
- [ ] After deploying: `tala-db migrate` (migration `0003`), then add `https://<host>/tala/mcp` as a custom connector in Claude and try "how many espresso beans do I have?".
- [ ] If anything sits in front of the Worker (WAF, Access, bot protection), let Anthropic's range `160.79.104.0/21` reach `/tala/mcp`, `/tala/auth/oauth2/*` and `/.well-known/*`.

**Before 0.2.0 (built-in sign-in)**
- [ ] `@talajs/auth` is a new package, and npm can only set up trusted publishing for a package that exists. When the 0.2.0 version PR is merged, CI publishes the other four and then fails on `@talajs/auth` (it's published last for this reason). Then pull `main`, `npm login`, and run `pnpm release`: it skips what's already on npm and publishes `@talajs/auth`. Finally add its trusted publisher (Environment empty), as for the others.
- [ ] Workers plan: magic link is the default and runs on Free. Turn on password sign-in (`methods.password`, in both `createTalaAuth` and the admin config) only on Workers Paid.
- [ ] Create a Neon project, so the open M1 item can be checked: the WebSocket driver, cold start, and scale to zero (including Hyperdrive's pooled connections). Your first consumer uses Neon, so also try sign-in there with the `neon` driver (magic link, accept an invitation).
- [ ] Decide on multi-store stock (M3 known limitation): add a per-store link table before 0.1.0, or document it.

**Hardening (optional)**
- [ ] Add a Cloudflare rate-limiting rule for `POST */v1/terminal/pair` (for example 10 requests per minute per IP).

**Payments (when ready)**
- [ ] Ask the bank for the full ePay integration guide: auth scheme, base URLs, sandbox credentials, response codes, refund/void/status endpoints, and whether there's a hosted page or tokenization (see §7.7).

**Tables (§7.23)**
- [ ] After deploying 0.19: `tala-db migrate` (migration `0025`), then add the café's sections and tables on the store page.
