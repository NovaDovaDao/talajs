# Proposal: one batch loader for each request

Ticket: BAD-78.

## Why

Since 0.22, `createDb()` shares one Prisma client between all requests of a Worker instance. That
client has one batch loader: one list of waiting queries and one timer. All `findUnique` queries, and
all queries in a transaction, go through it. Thus, the timer of request A also sends the queries of
request B. Workers do not let one request use the connection of a different request. The results are:

- a read fails with error 500;
- an order change gets no answer, and its transaction keeps the order locked.

Local measurements of the full product, with the database at 10 ms:

| Order changes within 200 ms | Groups with a fault, `pg` | Groups with a fault, Neon driver |
|---|---|---|
| 2 | 32 % | 22 % |
| 3 | 44 % | 49 % |

The identifiers of the requests are not the cause. Tala already accepts a UUIDv7 that the client makes,
and the fault occurs between different requests with different identifiers.

## What Changes

- **Batch loader:** each `TalaDb` gets its own. The Prisma client, with its compiled schema and
  compiled queries, stays shared.
- **Test without a database:** it starts requests together through the real `createDb()`, for both
  drivers, and checks that each query used the connection of its own request. It is part of `pnpm test`.
- **Test in workerd:** 2 and 3 order changes at the same time, through the example Worker.
- **Prisma version:** it is already exact. `pnpm lint` now fails if it is not. `createDb()` stops with a
  clear error if the Prisma client does not have the parts that Tala uses.
- **Documents:** correct the statement in `docs/design/worker-cpu.md` that shared batches are safe.

## Capabilities

### New Capabilities

- `request-isolation`: requests that one Worker instance handles at the same time do not use the
  database work of each other.

### Modified Capabilities

None.

## Impact

- **`@talajs/db`:** about 20 lines in `src/db.ts`, and tests. No migration. No change to the public API.
- **`examples/worker`:** one test. **`scripts/check-versions.mjs`:** one check.
- **Other packages:** no change to their code. They get the correction through `createDb()`.
- **Applications:** update all `@talajs` packages together, then deploy. No code change is necessary.
  Design, "Update of an application", tells what to do with an interim change.
- **Release:** a patch changeset. The release to npm is a separate approval.
