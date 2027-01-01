# Design: one batch loader for each request

## Context

`packages/db/src/db.ts` keeps one Prisma client for each URL and driver (`sharedClient`). Each
`TalaDb` has its own `Connection`, which a query finds through `AsyncLocalStorage`.

In Prisma 7.10.1, the client has one `_requestHandler`, and this has one `DataLoader`. The `DataLoader`
has one flag, `tickActive`. When the flag is set, a second request adds its query to the list and
starts no timer. The timer of the first request then sends the queries of both, in the context of the
first request:

- Two `findUnique` queries become one query, on the connection of the first request.
- A query in a transaction goes to the correct connection, but from the incorrect request. The runtime
  refuses it, and the transaction stays open.
- If the first customer leaves before the timer runs, the flag can stay set. Then later requests of
  that Worker instance also get no answer.

`docs/design/worker-cpu.md` says that a shared batch is safe. That is incorrect.

## Goals / Non-Goals

**Goals:** 0 failed requests, 0 requests without an answer and 0 locks that stay, for both drivers, at
the CPU cost of 0.22.

**Non-Goals:** a time limit for transactions, time limits in the admin, a new data layer, Prisma 8.

## Decisions

### 1. Each `TalaDb` gets its own batch loader

| Correction | CPU for each normal request | First use | Memory | Private parts of Prisma |
|---|---|---|---|---|
| 0.22 (has the fault) | 5 to 11 ms | Once for each instance | Base | None |
| **Own batch loader (selected)** | 5 to 11 ms | The same as 0.22 | One small object for each request | `_originalClient`; `_requestHandler` with its constructor and `logEmitter` |
| Pool of Prisma clients in `createDb()`, one for each request that runs | 6 to 9 ms when warm | 40 to 60 ms more for each extra client | About 2.5 MB for each client | None |
| A new client for each request (`reuse: false`) | 34 to 51 ms | In each request | Freed after the request | None |

The values are local measurements, and each correction had 0 faults. The values of the pool come from an
equivalent change in an application, which gave each request that runs its own client.

The final check measured old and new code together, for order lists and order changes with both drivers:
8.8 to 12.6 ms of CPU for each request. The new code used 0.98 to 1.03 times the CPU of the old code.

The pool is the best correction with only public functions. It is not selected:

- The first use of each extra client passes the limit of 10 ms of the Workers Free plan. This occurs
  when requests overlap, which is when the fault occurs now.
- It needs code to lend a client, take it back, and replace it when a request ends without `dispose()`.

It is the alternative if a later Prisma removes the private parts.

Two other ideas with public functions do not work. `findFirst` in place of `findUnique` corrects reads,
but each query in a transaction still uses the batch loader. A query extension runs before the batch
loader and cannot avoid it.

The correction is one function in `db.ts`. `createDb()` calls it on the shared client, before
`$extends`:

```ts
function ownLoader(shared: PrismaClient): PrismaClient {
  const raw = (shared as unknown as { _originalClient?: { _requestHandler?: RequestHandler } })
    ._originalClient
  const handler = raw?._requestHandler
  if (!raw || !handler?.logEmitter) throw new Error(/* decision 3 */)
  const own: PrismaClient = Object.create(raw)
  const set = (key: string, value: unknown) => Object.defineProperty(own, key, { value })
  set('_originalClient', own) // $extends starts from this field, so forTenant() gets the loader too
  set('_requestHandler', new handler.constructor(own, handler.logEmitter))
  return own
}
```

A prototype of this function passed the test of decision 2 and the type check. The earlier experiment
also replaced `_appliedParent`. Prisma reads that field for `$parent`, which Tala does not use, and refers
to it in `_createItxClient`, which makes the client of a transaction. The final check saw no effect on
transactions, so this design does not replace it.

`reuse: false` does not change. Its client is private and has its own loader.

### 2. The test uses the real `createDb()` and a false driver

`packages/db/src/batch-loader.test.ts` replaces `@prisma/adapter-pg` and `@prisma/adapter-neon` with
`vi.mock`. The false drivers record two names for each query: the request that sent it, and the request
that owns the connection. The test has its own `AsyncLocalStorage` for the name of the request. It uses
no private part of Prisma, no database and no network.

A test of the private parts alone is not sufficient: if Prisma keeps the field but stops using it, such
a test passes while the fault is back.

The test runs in Node. Node has no limit between requests, so the test looks at who sent each query, not
at an error. The second test, in `examples/worker`, runs in workerd and looks at the real result.

### 3. The Prisma version is exact, and a wrong one stops with a clear error

`packages/db/package.json` already has 7.10.1 without `^` for `@prisma/client`, `@prisma/adapter-pg`,
`@prisma/adapter-neon` and `prisma`. `scripts/check-versions.mjs` gets a check that the four are exact
and equal, because a later edit could change this.

An application can still force a different version with an override. Then `createDb()` throws:

> This version of @prisma/client does not work with @talajs/db. Remove your override of @prisma/client,
> then install again.

It does not change to `reuse: false` by itself: that hides the problem from the tests and can pass the
CPU limit in production. The check finds a part that is absent, not a part that is no longer used. The
test of decision 2 finds that, so each Prisma update must run it.

## Update of an application

1. Update all `@talajs` packages to the same new version, and remove an override of `@prisma/client`.
2. In the same deploy, remove an interim change for this fault, if there is one. Do not remove it before
   the update.

| Interim change | Is it safe with the new version? | Why remove it |
|---|---|---|
| A different URL for each request that runs (for example `application_name`) | Yes | Each URL costs a Prisma client: 40 to 60 ms CPU at the first use, and memory |
| `reuse: false` in `createDb()` | Yes | 34 to 51 ms CPU for each request |
| `idle_in_transaction_session_timeout` on the database user | Yes | **Keep it.** It frees a lock if a transaction stays open for a different reason |

To go back to the version before, put the interim change back in the same deploy.

## Risks / Trade-offs

- **Prisma changes a private part** → exact version, clear error, and a test that finds a silent change.
- **The measurements are local** → the real Cloudflare network, Hyperdrive and Neon were not tested.
  The correction removes the shared object, so it does not depend on them.
- **Queries of one request still go together in one batch** → this is correct, and saves queries.
