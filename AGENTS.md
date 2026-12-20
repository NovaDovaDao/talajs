# AGENTS.md

Instructions for coding agents working on Tala. For people, start with `README.md`.

Tala is an open-source (Apache-2.0), multi-tenant commerce core for cafés and lounges, built for
Cloudflare Workers + Postgres and embedded in someone else's Worker. Design and decisions:
`docs/PLAN.md` (§2 architecture, §7 decisions, §8 the maintainer's open items).

## Hard rules

- **Business-agnostic.** No consumer-specific code, names, prices, or config. A real café is the
  first consumer; it lives in a different repo.
- **Contracts first.** Every request, response and event is a Zod schema in
  `packages/contracts/src/api/*`. The API, admin, register and MCP all derive from it.
- **Money** is integer minor units plus a `currency`. Never floats. Totals and tax go through
  `packages/contracts/src/pricing.ts` / `money.ts`, nowhere else.
- **Tenancy** is enforced in one place: handlers get a `TenantDb` (`packages/db/src/tenant.ts`) and
  never the raw client. Every tenant-owned table has `tenant_id`, per-tenant unique keys and
  composite FKs `(tenant_id, x_id)`.
- **IDs** are UUIDv7 and may come from clients (they double as sync dedupe keys).
- **Side effects after commit:** write domain events to the outbox inside the transaction; email,
  webhooks and so on happen in the queue consumer, idempotently.
- **The register never needs the cloud to complete a sale.** Don't add online-only steps to the sale
  path; see `docs/sync-protocol.md`.
- **Workers runtime:** no Node-only APIs in published runtime code (no `fs`, long-lived connections,
  or timers that outlive a request). Node is fine in CLIs, scripts and test setup.
- Never edit a released migration. Never commit secrets (`.env` is ignored). Never push without
  being asked.

## Layout

| Package | What | Depends on |
|---|---|---|
| `contracts` | Zod API schemas, money/pricing, ids, sync types | zod only |
| `db` | Prisma schema, SQL migrations, `tala-db migrate`, `createDb`, `TenantDb` | — |
| `api` | `createTalaApp` (Hono), queue consumer, auth adapters, payment-adapter interface | contracts, db |
| `auth` | Optional built-in sign-in (Better Auth), schema `tala_auth` | api (peer), contracts, db |
| `mcp` | Optional remote MCP server for merchants | api, auth, contracts, db |
| `usdc`, `wompi` | Payment adapters | api (peer) |
| `dte-sv` | El Salvador electronic tax documents | api (peer) |
| `admin` | React 19 + Vite + shadcn admin, static build | (bundles register, ui) |
| `register` | Register screens over a `RegisterData` interface (private, bundled) | contracts, ui |
| `ui` | shadcn components and styles (private, bundled) | — |
| `examples/worker` | Reference deployment and end-to-end harness (not published) | everything |

Inside `api`: `routes/` are thin Hono handlers (`@hono/zod-openapi`); logic lives in `domain/` as
plain `(ctx, input) => result` functions. Adapters (payments, fiscal, auth) implement interfaces
from `api` and live in their own packages, never inside `api`.

Dependencies only point down this table. `contracts` never imports `db`; `api` never imports an
adapter package.

## Commands

```sh
pnpm install
pnpm check                                  # lint + build + typecheck + test: what CI runs
pnpm --filter @talajs/api test              # one package
pnpm --filter @talajs/api exec vitest run test/orders.test.ts -t "voids"   # one test
pnpm --filter @talajs/api typecheck
pnpm format                                 # Biome, writes fixes
pnpm --filter @talajs/admin dev
```

To see a UI change in the real app (admin and register against the example worker), follow
`.claude/skills/run-tala-admin/SKILL.md`. The user may have servers on 5173 and 8787: check
first, and use `TALA_ADMIN_PORT` / `TALA_API_PORT` rather than stopping theirs.

Run the affected packages' `typecheck` and `test` before you say something is done, and
`pnpm lint` before committing. Tests run in workerd (`@cloudflare/vitest-plugin`), not Node.

## Test prerequisites

- **Postgres** whose database name contains `test`: defaults to
  `postgresql://localhost:5432/tala_test`, override with `TALA_TEST_DATABASE_URL`. Test setup drops
  and recreates the `tala` and `tala_auth` schemas in it, then runs every migration.
- **anvil** (Foundry) on `PATH` for `@talajs/usdc`.
- **Chromium** for `@talajs/register` and `@talajs/admin` (the widget and checkout page tests):
  `pnpm --filter @talajs/register exec playwright install chromium`.

If a prerequisite is missing, say so; don't skip or delete the tests.

## Schema changes

1. Edit `packages/db/prisma/schema.prisma`.
2. Bring a scratch DB to the current migrations, then
   `TALA_DEV_DATABASE_URL=… pnpm --filter @talajs/db migration:diff > packages/db/migrations/000N_<name>.sql`.
3. Review the SQL by hand: add CHECK constraints, backfills, and the composite tenant FKs.
4. Destructive changes are expand/contract across two releases.
5. A release with a migration is at least a **minor** bump, and its changeset says
   "run `tala-db migrate`".

Details: `packages/db/README.md`.

## Code style

- TypeScript strict with `noUncheckedIndexedAccess`. No `any`, no non-null `!` (Biome errors).
- Biome formats: 2 spaces, single quotes, no semicolons, 100 columns. Don't hand-format.
- Tests (Vitest) resolve workspace imports to source through the `@talajs/source` export
  condition. The Workers-facing packages (`api`, `auth`, `mcp`, `usdc`, `wompi`, `dte-sv`,
  `examples/worker`) typecheck against their dependencies' built `dist/` instead, so after changing
  `contracts`, `db` or `api`, run `pnpm build` (or build those packages) before typechecking.
- User-facing copy is plain, short English sentences. Error messages tell the person what to do
  next (see `packages/usdc/src/index.ts` for the tone).
- Tests next to the behaviour: API tests go through HTTP in `packages/api/test/*.test.ts`, using
  `fixtures.ts` / `helpers.ts`; pure functions get unit tests beside the source.

## Commits, changesets, releases

- Conventional commits with a package scope: `feat(admin,register): …`, `fix(dte-sv): …`.
- Work on a feature branch; PRs target `main`.
- Any change to a published package needs a changeset (`pnpm changeset`), written for users. All
  published packages share one version (fixed mode).
- Adding a package: follow "Adding a package" in `RELEASING.md` (publish order, exports check,
  fixed group, first publish by hand).

## Docs

- Update the package README and `docs/` when behaviour or setup changes.
- Bigger features: a design doc in `docs/design/` first, and a short entry in `docs/PLAN.md` §7.
- Anything only the maintainer can do (accounts, secrets, deploys) goes in `docs/PLAN.md` §8.
