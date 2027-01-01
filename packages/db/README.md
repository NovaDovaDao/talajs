# @talajs/db

Tala's Postgres schema (everything lives in the `tala` schema), SQL migrations, the `tala-db` migration CLI, and a tenant-scoped Prisma client.

## Applying migrations (consumers)

```sh
npx tala-db migrate --url "$DIRECT_DATABASE_URL"   # or set TALA_DATABASE_URL
npx tala-db status
```

History is recorded in `tala._migrations`. Tala never reads or writes your own migration tables, so run `tala-db migrate` alongside your own tool, in either order. Use a direct (non-pooled) connection for DDL. Releases that add migrations say so in the changelog.

From code (Node):

```ts
import { migrate } from '@talajs/db/migrate'
await migrate({ url, log: console.log })
```

## Time zone: keep database sessions in UTC

Prisma's Postgres adapters (pg and Neon) send and read timestamps as UTC without an offset. That's only correct when the database session's time zone is UTC. Neon and most hosted Postgres default to UTC, but a local install often uses the machine's zone. Otherwise, times Tala writes are stored shifted by the offset: database defaults such as `now()`, and date-range reports, then disagree with them.

`tala-db migrate` warns when the zone isn't UTC. Set it once for the database:

```sql
ALTER DATABASE your_database SET timezone TO 'UTC';
```

## Using the client

```ts
import { createDb } from '@talajs/db'          // resolves the workerd client under wrangler

const db = createDb({ url: env.HYPERDRIVE.connectionString })  // driver: 'pg' | 'neon'
try {
  const t = db.forTenant(tenantId)           // every query is scoped to this tenant
  await t.item.findMany()
} finally {
  ctx.waitUntil(db.dispose())
}
```

`db.client` is unscoped. Reserve it for system work such as webhook ingestion and tenant provisioning. The tenant boundary is described in `src/tenant.ts`.

`createDb()` is cheap to call per request: the Prisma client behind it is built once per isolate (per URL and driver) and shared, and each `TalaDb` opens its own connection on its first query, closed by `dispose()`. Run a request's work inside `db.run(() => …)` so interactive transactions use that connection too; outside it, a transaction opens one of its own. This needs `nodejs_compat`, which node-postgres needs anyway. `createDb({ url, reuse: false })` builds a private client every time, as before 0.22 (much slower to start). Why: [`docs/design/worker-cpu.md`](../../docs/design/worker-cpu.md).

The Prisma client is shared, but its batch loader is not: each `TalaDb` has its own, so requests at the same time never send each other's queries. This uses private parts of Prisma, so `@talajs/db` needs its exact version of `@prisma/client`. Do not override that version: `createDb()` stops with an error if the parts are absent.

## Updating Prisma (Tala contributors)

Give `@prisma/client`, `@prisma/adapter-pg`, `@prisma/adapter-neon` and `prisma` the same exact version (`pnpm lint` checks this). Then run these from the root of the repository. The build also runs `prisma generate`; without it, the test can't start in a new clone.

```sh
pnpm --filter '@talajs/db...' build
pnpm --filter @talajs/db exec vitest run src/batch-loader.test.ts
```

The test needs no database, and it fails if Prisma no longer uses the private parts in the same way.

## Changing the schema (Tala contributors)

1. Edit `prisma/schema.prisma`.
2. Bring a scratch database to the current release: `TALA_DATABASE_URL=… pnpm exec tala-db migrate` (after `pnpm build`).
3. Generate the next migration from that database:
   `TALA_DEV_DATABASE_URL=… pnpm migration:diff > migrations/000N_<name>.sql`.
4. Review the SQL, and add any CHECK constraints or data backfills by hand.
5. Never edit a migration that has been released. The runner refuses to run if a checksum changes.

Tests (`pnpm test`) need a Postgres database whose name contains `test`. They default to `postgresql://localhost:5432/tala_test`, or set `TALA_TEST_DATABASE_URL`. The tests drop and recreate the `tala` schema in it.
