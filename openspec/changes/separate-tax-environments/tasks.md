# Tasks

Write the test of each scenario before its code. Test titles start with the identifier (`B1 …`).

## 1. Contracts

- [x] 1.1 In `packages/contracts/src/api/fiscal.ts`, add `CLOSED` to `FiscalDocumentStatus`, and
  `production` to `FiscalDocument`.
- [x] 1.2 Add `waitingTestDocuments` (integer) and `closedTestDocuments` (integer, optional, only in
  the answer of `PUT /fiscal`) to `FiscalAccount`. Write a comment for each.
- [x] 1.3 Add `production` to the document in `packages/register/test/fake-data.ts`.

## 2. Database

- [x] 2.1 In `schema.prisma`, add `CLOSED` to `FiscalStatus` and remove the default of
  `FiscalDocument.production`.
- [x] 2.2 Generate `packages/db/migrations/0027_fiscal_environments.sql` with `migration:diff` from a
  scratch database. Do not edit a released migration.
- [x] 2.3 Add by hand the `CHECK` and the correction of `sv:%` documents (design, decision 8).
- [x] 2.4 Write `packages/db/src/fiscal-environments.test.ts`: A2, A3, D6. For A2, migrate to 0026 with
  a copy of the folder, insert rows, then migrate to 0027.

## 3. The rule

- [x] 3.1 Write `packages/api/src/domain/fiscal-environment.ts` with the exports of decision 2. Bind
  `tenant_id` in the SQL of `lockAccount`.
- [x] 3.2 Send each adapter call with a stored document through `authorityFor`. The `grep` command in
  the design prints nothing.
- [x] 3.3 In each transaction that creates or changes a tax document, call `lockAccount` before any
  other fiscal row, and use the account that it returns.
- [x] 3.4 Write each result with the expected status, and stop when no row changes.
- [x] 3.5 Write `session.set` with the check of the environment.

## 4. Paths

- [x] 4.1 Apply `inEnvironment` or the guard to each row of the table in decision 3.
- [x] 4.2 `setupFiscalAccount`: keep the environment when it is not given, refuse the change to test,
  close, move the counter, resolve review items, audit, and return `closedTestDocuments`.
- [x] 4.3 `nextInSequence`: use `sequenceKey`, and start the test counter from the old counter.
- [x] 4.4 `sweepFiscal` and `sweepNow`: close stragglers of production accounts first. Find the
  businesses through the account, so that the limit of 100 businesses does not hide them and manual
  test accounts do not fill it.
- [x] 4.5 `invalidateIfRefunded`: decision 3, row 4, and decision 7. Without an account, the behavior
  does not change.
- [x] 4.6 Update the comments of `FiscalAdapter` in `packages/api/src/fiscal.ts`: the documents that an
  adapter gets are always in the environment of the account, and `sequence` has one counter for each
  environment.
- [x] 4.7 Write `packages/api/test/fiscal-environment.test.ts`: A1, B3, C1 to C5, D1 to D5, E1 to E4,
  F1 to F5, G1 to G4. Keep the tests in `fiscal.test.ts` without changes to their expectations.

## 5. `@talajs/dte-sv`

- [x] 5.1 Mock: find the environment from the address, record it in `requests`, and reject a document,
  batch, contingency event or invalidation with a different `ambiente`. Do no check for an address that
  is not one of `HACIENDA_URLS`.
- [x] 5.2 Receipt text "Cerrado (prueba)" for `CLOSED`.
- [x] 5.3 Write `packages/dte-sv/test/worker/environments.test.ts`: B1, B2, C6, G1.

## 6. Admin

- [x] 6.1 Write `packages/admin/src/lib/fiscal-environment.ts` and its test: the text of the dialog, the
  text after the save, and "can this document change".
- [x] 6.2 Use it in the account dialog, the list and the order card (decision 9).
- [x] 6.3 Examine the dialog, the list and an order with the `run-tala-admin` skill, with
  `DTE_MOCK=true`, and made-up data. Keep the pictures out of the repository.

## 7. Documents and release

- [x] 7.1 `docs/design/dte.md`: the status list, the counters, and a short section on the two
  environments.
- [x] 7.2 `packages/dte-sv/README.md`: "Going live" says what the change does, and that a change back
  to test is refused while production documents wait.
- [x] 7.3 `docs/PLAN.md` §7: a short entry. §8: run `tala-db migrate` (0027), deploy, and then change
  an account to production.
- [x] 7.4 A changeset, **minor**, for users: run `tala-db migrate`, the new status, the note about a
  rollback, and the note for operators with their own adapter.
- [x] 7.5 `pnpm build`, `pnpm format`, `pnpm check`, and
  `openspec validate separate-tax-environments --strict`.

## 8. A reissue that the change to test interrupts

- [x] 8.1 `PUT /fiscal`: make one review item for each replaced production document that is still valid
  (design, decision 7). Close it when the original is invalidated.
- [x] 8.2 The second step of a reissue answers with the text of the item.
- [x] 8.3 Admin: "Invalidate" in the history of the order for that document.
- [x] 8.4 Tests F6 to F9, with a gate between the two steps, and F8 with the export of `dte-sv`. Seed
  faults 19 to 21.
- [x] 8.5 `docs/design/dte.md`, `packages/dte-sv/README.md` and the changeset.

## 9. The reason of an invalidation by hand

- [x] 9.1 `invalidateDocument`: with an accepted replacement in the same environment, send `error` and
  name the newest (design, decision 10).
- [x] 9.2 Tests F10 and F11 in `api`, and in `dte-sv` with the document that the mock receives. Seed
  fault 22.
- [x] 9.3 `docs/design/dte.md`, `packages/dte-sv/README.md` and the changeset.

## 10. Chains, many originals, and the text of the item

- [x] 10.1 `reviewReplacedOriginals`: also find an original whose replacement was replaced or
  invalidated later, and name the newest valid one in the chain (design, decision 7).
- [x] 10.2 Use a constant number of queries.
- [x] 10.3 The text says only what Tala knows, and gives the steps for the two cases. The admin dialog
  says the same.
- [x] 10.4 Tests F12 and F13. Seed faults 23 and 24.
- [x] 10.5 `docs/design/dte.md`, `packages/dte-sv/README.md` and the changeset.
