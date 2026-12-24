# CPU per request on Workers

Status: built in 0.22 (PLAN §7.26).

## Problem

Cloudflare's free Workers plan allows 10 ms of CPU per request. A café on Tala 0.21 measured
50–85 ms for a request that was turned away with a 401 before any route ran, 136–445 ms for the
public menu, and a daily p50 of about 80 ms. A few percent of requests failed with
`exceededResources` (503), including order writes from the register.

The cost came before any route logic. `dbMiddleware` called `createDb()` on every request, which
built a new `PrismaClient`. Prisma 7's client then:

- parses the whole schema (88 KB, 67 models) in its WebAssembly query compiler (`new QueryCompiler({ datamodel })`), once per client;
- builds its parameterization graph, once per client;
- compiles each query into a plan, with a plan cache that lives on the client.

So every request paid for all three, and started with an empty plan cache. The WebAssembly module
itself is compiled once per isolate; that part was never the problem.

Measured in Node against local Postgres (`@talajs/db` 0.21): `createDb()` 6–34 ms of CPU, its
first query 25–240 ms, and every later query 0.2–0.4 ms. A shared client answers the same query
in 0.2–0.4 ms from the start.

## Decision

**One Prisma client per isolate, per connection string and driver, with a connection per request.**

Workers don't allow a socket opened by one request to be used by another, so the client can't
simply be hoisted with its driver pool. Instead:

- `createDb()` keeps one `PrismaClient` per `(driver, url)` in module scope. Its driver adapter
  (`routingAdapter` in `packages/db/src/db.ts`) owns no connection.
- Each `TalaDb` has its own `Connection`: the real driver adapter (`PrismaPg` or `PrismaNeon`),
  opened on the first query and closed by `dispose()`. A request that makes no query opens
  nothing.
- Queries find their `TalaDb`'s connection through `AsyncLocalStorage`. `TalaDb.client` is the
  shared client with a query extension that runs each operation inside that `TalaDb`'s scope, so
  queries go to the right connection wherever the client is used.
- Interactive transactions start on the adapter, not through the extension. `TalaDb.run(fn)`
  makes the connection current for `fn`, and Tala's request handlers, queue consumer, auth and
  MCP server run inside it. A transaction started outside any `run()` gets a connection of its
  own, closed when it commits or rolls back: correct, one extra connection.
- Prisma batches `findUnique` calls made in the same tick (a `setTimeout(0)` per client). With a
  shared client, two requests' lookups can land in one batch, which then runs on the connection of
  the request that scheduled it. That request is still waiting on its own lookup in the same
  batch, so its connection is open; the other request's promise resolves from it. Tested with
  concurrent `TalaDb`s in `packages/db/src/db.test.ts` and through the API suite in workerd.
- `createDb({ reuse: false })` builds a private client every time, as before.

`AsyncLocalStorage` comes from `node:async_hooks`, which needs `nodejs_compat` (or `nodejs_als`).
Every deployment already has it: `@talajs/db` imports node-postgres, which needs it too.

### Alternatives

- **Neon's HTTP driver, shared across requests.** Stateless, so it could be shared without any
  routing, but it can't run interactive transactions, which order commits and payments need, and
  Hyperdrive users would still need something else.
- **Cache Prisma's compiler and plans and keep a client per request.** Not possible through
  Prisma's public API: the compiler and plan cache are private to the client engine.
- **Move hot paths off Prisma.** A second data layer to keep in step with the tenant scoping.
  Not needed once the client is shared.

## The shop menu

`GET /v1/shop/stores/:store/menu` is the same for every visitor. It is kept in isolate memory
(`packages/api/src/lib/menu-cache.ts`), keyed by URL, shop key and whether customer accounts are
on:

- for 15 s at most;
- dropped as soon as this isolate handles a successful write for the business: any non-GET
  request under `/v1/tenants/:id` or in the shop API. Writes handled by other isolates show
  within the 15 s;
- only when the menu is taking orders. A closed shop's menu is built every time, so a shop
  reopens on the next request once it is fixed (a payment module funded on-chain goes through no
  API write). This is the payment checks' rule (§7.25): only good news is cached;
- answered with an `ETag`, and `304` to `If-None-Match`.

A cached menu skips the rate limit and the database. A shop key that isn't shaped like one
(`pk_` and 32 base64url characters) is a 401 without a lookup.

## Polling

The register's Online button polls every 15 s, and every 60 s while its tab is hidden (it still
chimes, later). The admin's other pollers already stop while the tab is hidden, TanStack Query's
default.

Not built: an `ETag` on the orders list. A cheap "has anything changed" check needs an
`updated_at` on orders that every write keeps current (a migration, and care that line, payment
and fiscal changes touch it). Left for when the shared client's numbers are known in production.

## Measured

`wrangler dev` on an M-series Mac, local Postgres through the Hyperdrive binding, the example
Worker: CPU of the `workerd` processes divided by requests, 100 sequential requests each after
warming up. About 1.4 ms of each number is wrangler's local proxy, which production doesn't have.

| Request | 0.21 (`reuse: false`) | 0.22 |
|---|---|---|
| No token (401) | 13.6 ms | 1.6 ms |
| Shop menu with a malformed key (401) | 24.3 ms | 1.7 ms |
| `GET /me` | 13.2 ms | 1.7 ms |
| Orders list | 32.1 ms | 8.8 ms |
| Items list | 26.9 ms | 7.2 ms |
| Shop menu | 32.1 ms | 1.6 ms cached, about 9 ms when built |

Production CPU is several times local (slower cores, and code that runs too rarely to be
optimised), so the free plan's 10 ms is met for requests that need no database and for cached
menus, but probably not yet for authenticated lists. What's left is Prisma's query runtime and the
driver's own work (node-postgres over `cloudflare:sockets`), per query.

## Guarded by

- `packages/db/src/db.test.ts`: no connection before the first query; one connection per
  `TalaDb`, closed by `dispose()`; separate connections for concurrent `TalaDb`s (with batched
  lookups); transactions inside and outside `run()`; `reuse: false`.
- `packages/api/test/worker-cpu.test.ts`: a missing token, a bad shop key, an unknown route and a
  CORS preflight do no database work; a cached menu does none either, and comes with an `ETag` and
  `304`; a change to the business shows at once; a closed shop's menu isn't kept.

A CPU budget in CI was considered and not added: CPU time isn't visible to code in workerd, and
process CPU on shared CI runners is too noisy to fail a build on. The tests above guard the
causes (a client per request, database work before auth, an uncached menu) deterministically.
