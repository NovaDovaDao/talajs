# Tasks

Write each test before the correction, and see it fail. Test titles start with the identifier (`A1 …`).

## 1. Test without a database

- [x] 1.1 Write `packages/db/src/batch-loader.test.ts` (design, decision 2): A1, A2, A3, C1 for both
  drivers, with 2 and 3 requests for A1 to A3; A4 for both drivers; D1. Put a time limit of 1 s on B in C1.
  Prisma sends `COMMIT` through `executeRaw` of the driver: check who sent it, but count it apart.
- [x] 1.2 Run `pnpm --filter @talajs/db exec vitest run src/batch-loader.test.ts` on the old code. A1, A2,
  A3, A4 and C1 fail. Only D1 passes.

## 2. Test in workerd

- [x] 2.1 Write `examples/worker/test/concurrent-orders.test.ts` (B3). Make a business and 3 orders with
  the service token. Send 20 groups of 2 and 20 groups of 3 `PATCH` requests together with
  `exports.default.fetch`, each with a time limit of 4 s. Then count the locks that stay in
  `pg_stat_activity`. Use `application_name` or the start time to ignore other sessions.
- [x] 2.2 Run it on the old code and see it fail. If it passes on the old code, it proves nothing: do not
  commit it, and report this.

## 3. Correction

- [x] 3.1 In `packages/db/src/db.ts`, add `ownLoader` and use it in `createDb()` (design, decision 1).
  Write a comment that tells why it exists and which private parts it uses.
- [x] 3.2 Add the error of decision 3, and its test E2 with a false client class in `makeCreateDb`.
- [x] 3.3 In `scripts/check-versions.mjs`, check that the four Prisma packages of `packages/db` are exact
  and equal (E1).
- [x] 3.4 All tests of sections 1 and 2 pass.

## 4. Documents

- [x] 4.1 `docs/design/worker-cpu.md`: correct the item about batches, and add the new tests to "Guarded
  by".
- [x] 4.2 `docs/PLAN.md` §7.26: one item about the own batch loader and the private parts.
- [x] 4.3 `packages/db/README.md`: the client is shared, but the batch loader is not; do not override the
  version of `@prisma/client`; run `batch-loader.test.ts` at each Prisma update.
- [x] 4.4 Add a **patch** changeset for `@talajs/db` with the text of F2. No migration.

## 5. Checks

- [x] 5.1 `pnpm check` passes. If Postgres, anvil or Chromium is absent, say so.
- [x] 5.2 `openspec validate own-batch-loader --strict` passes.
- [ ] 5.3 The validator, not the implementer, measures B1, B2, C2, D2 and F1 and seeds the faults below.

## Faults that the validator must seed

Seed one fault at a time, and put the code back after each one.

| Fault | Must fail |
|---|---|
| S1 Prisma: `_requestHandler` gets a different name | A1 to A4, C1 and D1, with the error of E2 |
| S2 Prisma: the field stays, but Prisma uses a different one | A1, A2, A3, A4, C1 |
| S3 Prisma: one batch loader for all handlers | A1, A2, A3, A4, C1 |
| S4 Tala: `createDb()` does not call `ownLoader` | A1, A2, A3, A4, C1, and B3 |
| S5 Tala: all `TalaDb`s of one client get the same own loader | A1, A2, A3, A4, C1 |
| S6 Tala: `ownLoader` does not replace `_originalClient` | A1, A2, A3, A4, C1 |
| S7 Tala: `createDb()` constructs a Prisma client each time | D1 |
| S8 `^7.10.1` for `@prisma/client` in `packages/db/package.json` | `pnpm lint` |

## Follow-up (not in this change)

- Recommend `idle_in_transaction_session_timeout` in the setup documents, or set it in Tala.
- A time limit for requests in the admin and the register, so that a request without an answer shows an
  error.
- A test on the deployed example Worker, with Hyperdrive and with Neon.
- Tell the Prisma project about the results (their issue 28732), and remove the private parts when
  Prisma corrects it.
