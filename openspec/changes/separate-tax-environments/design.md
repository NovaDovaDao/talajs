# Design: keep test and production tax documents apart

## Context

`packages/api/src/domain/fiscal.ts` ("the domain file") holds the full flow. The adapter
(`@talajs/dte-sv`) makes, signs and sends documents. One account exists for each business.

Result of the check of each claim in the ticket:

| Claim | Result |
|---|---|
| The export selects by month and status only | **Correct.** `runExport` (line 1392) also filters by store, but not by `production`. |
| `books.ts` does not check the environment | **Correct.** `issued` and `voidedDocuments` look at kind, status and month. |
| Waiting test documents go out with the production account | **Correct.** `transmitDocument` (639) and `resolveContingency` (741) read the account of today and do not compare it with the document. A `MANUAL` document goes out only after a change to automatic sending (line 265). |
| Hacienda's manual (6.3) forbids this | **Not checked.** The manual is not in the repository. The design does not depend on it. |
| One number sequence | **Correct.** The key in `adapter.ts` is `<type>:<establishment><point of sale>`, and `nextInSequence` (357) adds nothing to it. |

These results come from reading the code. The export run in the ticket was not repeated. Test B1 does
that.

More facts that the ticket does not contain:

- **The environment is already stored.** Migration 0013 added `fiscal_document.production`. It gave
  older documents the environment that the account had on that day, which can be wrong.
- **Resend changes the environment.** `resendDocument` (1030) builds a rejected test document again
  with the production account. The result has `ambiente` `01`, a test number, and a record that still
  says test.
- **`PUT /fiscal` without `production` puts a production account back in test,** because the adapter
  reads a missing value as `false`.
- **The mock does not compare environments,** so no test can see this fault now.

## Goals / Non-Goals

**Goals:** the four "done when" points of BAD-63, with one rule that BAD-65 can use without a copy.

**Non-Goals:** partial refunds and return events (BAD-65), different credentials for each
environment, a start number for production, a new setting for the register.

## Decisions

### 1. The environment stays in `fiscal_document.production`

The column exists, and each insert already sets it. A second column, or a table for each
environment, gives no more safety. Two changes make it reliable:

- The migration drops the default of the column. Then Prisma requires `production` in each `create`,
  and a new type of document without it does not compile.
- No code updates the column.

### 2. One module holds the rule: `packages/api/src/domain/fiscal-environment.ts`

| Export | Use |
|---|---|
| `inEnvironment(account)` | The `where` part `{ production: account.production }` for each query that selects documents to send, count or export. |
| `sameEnvironment(account, doc)` | The comparison. All code below uses it; no other code compares environments. |
| `assertSameEnvironment(account, ...docs)` | Throws `HttpError(409, 'invalid_state')` with a text for people. |
| `authorityFor(adapter, account)` | The only way to give a stored document to the adapter with an account. It has `transmit`, `sign`, `adjust`, `invalidate`, `attachments`, `defer`, `report`, `sendBatch`, `batchResults` and `runExport`. Each one calls `assertSameEnvironment` first, and then the adapter. |
| `lockAccount(tx, tenantId, 'share' \| 'update')` | Locks the account row and returns it as it is now (decision 6). |
| `sequenceKey(account, key)` | The name of the counter (decision 4). |
| `WAITING`, `closeWaitingTests(tx, …)` | The waiting states, and the one function that closes documents (decision 5). |

Why two layers: the query part keeps a straggler from stopping other documents. The guard stops a
document when a query is wrong. `authorityFor` also checks `replacement` in an invalidation.
`batchResults` gets the documents of the batch, so that it can check them.

The adapter interface keeps its signature. A guard in the adapter was rejected: each adapter would
need its own copy. BAD-65 adds its call to `authorityFor` and gets the rule.

Two places catch errors and change them to 422 `fiscal_error`. They must let an `HttpError` pass, or
the check must come before the `try`.

Texts:

- Test document, production account: "This is a test document. It can't be sent or changed now that
  tax documents are in production."
- Production document, test account: "This is a production document. Switch tax documents back to
  production to send or change it."

### 3. Each path and its environment

Line numbers are those of the domain file at commit `4bf75b0`.

| # | Path | Entry | How it gets the environment after this change |
|---|---|---|---|
| 1 | Sale at the register or API | `completeOrder` → `issueForOrder` (508) | Locked account (share). Written to the document. |
| 2 | Offline sale | `sync.ts` `complete` → `issueForOrder` | Same as 1, inside the savepoint. |
| 3 | Queue: `order.completed` | `transmitOrder` (726) → `transmitDocument` (639) | Compares before it claims. A straggler returns its status; no attempt is counted. |
| 4 | Queue: `refund.succeeded` | `invalidateIfRefunded` (1252) | Looks for the accepted document, then compares. Test document in production: nothing. Production document in test: one review item (decision 7). |
| 5 | Queue: receipt email | `receiptAttachments` (1618) | Straggler or other environment: no attachments. The email still goes. |
| 6 | Cron: `sweepFiscal` (860), from the example worker | `closeWaitingTests`, `transmitDocument`, `resolveContingency` (741) | First closes stragglers of production accounts. Then `inEnvironment` in each of the queries: pending, not reported, to send, batches, documents of a batch. |
| 7 | `POST /fiscal/sweep` | `sweepNow` (1601) | Same as 6, for one business. |
| 8 | `POST …/{id}/resend` | `resendDocument` (1030) | Locks, compares, then builds. |
| 9 | `POST …/{id}/reissue` | `reissueDocument` (1183) | Locks, compares the original, then issues. |
| 10 | `POST …/{id}/adjust` | `adjustRow` (1315) | Locks, compares the original, then issues. |
| 11 | `POST …/{id}/invalidate` | `invalidateRow` (1092) | Compares before the request. The event gets the environment of the document. An accepted replacement in the same environment gives the reason (decision 10). |
| 12 | `POST …/{id}/result` | `recordResult` (1503) | Compares before it records. This also protects the invalidation of a replaced original. |
| 13 | `GET /fiscal-documents/download` | `downloadDocuments` (1456) | `inEnvironment`. |
| 14 | `GET …/{id}/download` | `downloadDocument` (1435) | No filter: it reads the history. The file contains the environment of the document. |
| 15 | `GET /fiscal/exports/{id}` | `runExport` (1392) | `inEnvironment`, then `authorityFor(…).runExport`. |
| 16 | `GET /fiscal` | `testProgress` (196), `manualCount` | Test progress counts test documents, as now. `manualCount` uses `inEnvironment`. New `waitingTestDocuments`: 0 in production. |
| 17 | `PUT /fiscal` | `setupFiscalAccount` (217) | Locked account (update). Decisions 5 and 7. The change from manual to automatic uses `inEnvironment`. |
| 18 | `DELETE /fiscal` | `disableFiscalAccount` (292) | The environment does not change. Waiting documents still go out through 3, 6 and 7. |
| 19 | `POST /fiscal/check`, `POST /fiscal/outage` | 310, 1582 | They use no document. |
| 20 | `GET /fiscal-documents`, order page, orders list and its CSV | 914 to 985, `order-list.ts` | History: both environments, now with `production` in the document. |
| 21 | Admin | `tax-documents.tsx`, `fiscal-card.tsx`, `manual-send.tsx` | Calls the API above. It hides the actions when the environments differ. |
| 22 | Register | `receipt.tsx` | Shows the document of the order. It sends nothing. |
| 23 | MCP | `tools/read.ts` | No tool sends, changes or exports a tax document. `get_order` and `list_orders` do not return it. |
| 24 | Example worker | `src/index.ts` | `createTalaApp`, `createTalaConsumer` and `sweepFiscal`: paths 1 to 20. No code change. |
| 25 | `redeliverEvents` | `events/consumer.ts` | Puts an event in the queue again: path 3, 4 or 5. |
| 26 | The second step of a reissue, after path 9 or 12 | `invalidateReplaced` → `invalidateRow` | Compares, as path 11. If the account changed after the first step, the change (path 17) already made a review item, and the answer contains its text (decision 7). |

### 4. Numbers: test gets a new counter, production keeps the old one

- **Production** uses the key as it is now (`01:M001P001`). Thus a business in production sees no
  change, and old and new code share one counter during a deploy.
- **Test** uses `@test/` and the same key. No adapter makes a key that starts with `@test/`.
- **First test number:** when the test counter does not exist, it starts from the old shared counter.
  Thus test numbers do not repeat.
- **First change to production:** when the business has no production document, the old counter
  contains only test numbers. The transaction moves its value to the test counter (the larger of the
  two values) and deletes it. Production then starts at 1. When a production document exists, the
  transaction does not touch the counter.

Rejected: a migration that divides the counters. Between the migration and the deploy, the old code
would continue on the old key and make test numbers that exist already. Rejected: a new column in the
primary key, because the old code would fail after the migration.

Limit: while old and new code run together (seconds in a deploy), a business in test can get one test
number two times. This cannot occur in production.

### 5. A closed test document gets the status `CLOSED`

`VOIDED` means that the authority invalidated the document; the export reads it and the orders list
hides it. `CLOSED` means that Tala will never send it. The row keeps its document, signature, number,
contingency event, batch, attempts and last error. Only `status` and `nextAttemptAt` change. The audit
log has the person, the time and the number. No extra column is necessary.

- **Which documents:** `PENDING`, `MANUAL` and `CONTINGENCY`, sales documents and events. A
  `REJECTED` document has its final answer and stays as it is; the guard refuses a resend.
- **Final:** each write of a result names the status that it expects (`updateMany` with `id` and the
  old status). When the count is 0, the function stops: no review item, no contingency. Thus a late
  answer never opens a closed document.
- **Order inside `PUT /fiscal`:** lock, decide from the locked row, close, move the counter, update
  the account, then manual to automatic.
- **Accounts that are in production now:** the first sweep after the deploy closes their test
  documents. The migration does not do it, because the old code cannot read the new status.
- **Limit in the database:** `CHECK (production = false OR status::text <> 'CLOSED')`. The cast to
  text is necessary: Postgres does not permit a new enum value in the transaction that adds it.
- **Receipt:** `dte-sv` shows "Cerrado (prueba)" and not "Pendiente".

### 6. Two requests at the same time

Each transaction that creates or changes a tax document first locks the account row with `FOR SHARE`.
`PUT /fiscal` locks it with `FOR UPDATE`. Sales do not block each other. The change waits for open
sales, and a sale that starts later reads the new environment. The account is always the first fiscal
row that is locked, so the two sides cannot block each other.

The lock is in the Tala database only. It adds no online step to an offline sale.

Calls to the authority stay outside the transactions. They use the account as it was when they
started, so a test document that is on its way goes to the test address. Its result then finds the
status `CLOSED`. `session.set` writes only when `production` of the account is still the same.

An invalidation that the authority already accepted is always recorded. An invalidation that is only
signed (manual) is refused when the account changed in the meantime.

### 7. Change back to test

- **Explicit:** when `production` is not in the settings, the account keeps its environment.
- **Refused while production documents wait** (409, with the number). They are legal documents with
  time limits. To close them is wrong, and to keep them without sending is a risk that nobody sees.
  Text: "3 production documents still wait to be sent. Send them or record their results, then switch
  to test."
- **Rejected production documents do not stop the change.** Such a document can be impossible to
  correct, and it must not lock the account.
- **Refund of a production sale during test:** one review item, reason `other_environment`. The
  invalidation is a legal duty, so it must not disappear.
- **A reissue that is not complete:** the replacement was accepted, and Tala has no confirmation that
  the original was invalidated. No document waits, so the change is permitted. One review item for the
  original, reason `original_still_valid`.
  - **Which originals:** status `ACCEPTED`, with a replacement that is `ACCEPTED`, or `VOIDED` with a
    stamp. Without the second part, a chain is not found: B replaced A, then C replaced B.
  - **Which replacement the item names:** the newest valid one in the chain, by `issuedAt`. If none is
    valid, the newest one, and the text says that it was invalidated later. Then the original is
    possibly the only valid document, so the text says to invalidate it only if the sale was undone.
  - **What the text says:** only what Tala knows. The authority can have accepted an invalidation
    whose answer was lost, and then a second one is refused. Thus the person examines the original at
    the authority first. If it is already invalidated, they send by hand, invalidate, and record the
    stamp.
  - **Constant number of queries:** the replacements, the originals, the open items, and one
    `createMany`. Sales wait for the lock, and the transaction has a limit of 5 s. With queries for
    each original, 500 originals and a network delay of 2 ms were sufficient to stop the change.
  - **Who makes it:** `PUT /fiscal`, under its `FOR UPDATE` lock. Each answer of the authority is
    written under the `FOR SHARE` lock, so the change sees each replacement that is accepted, and no
    moment stays between the two steps. It also works when the request of the reissue stops. Only
    the change writes this item, one at a time, so two items for one document cannot occur. It reads
    the open items under the lock and makes only those that are missing.
  - **Who closes it:** `originalInvalidated`, in the transaction that sets the original to `VOIDED`
    (`invalidateRow`, or `recordResult` for an invalidation sent by hand). It uses `resolveReviews`,
    as a resend and a recorded result do. An invalidation that was on its way thus closes the item.
  - **Why a new reason:** `other_environment` tells about a refund, and the same document can have
    both items. The kind stays `FISCAL`.
  - **Rejected:** to make the item in the reissue when its second step fails. A Worker that stops
    between the steps would leave no item.
  - **Rejected:** to refuse the change until the original is invalidated. When the authority refuses
    the invalidation, the account could not change any more.
- **Accounts that are in this state now** keep their production documents. They wait until the
  account is in production again.

### 8. Old data

Migration 0027, generated and then edited by hand:

1. `ALTER TYPE fiscal_status ADD VALUE 'CLOSED'`.
2. `ALTER COLUMN production DROP DEFAULT` on `fiscal_document`. The code of release 0.22 always
   gives the value.
3. The `CHECK` of decision 5.
4. Correct `production` for kinds `sv:%` from `document #>> '{identificacion,ambiente}'`, only where
   the value is `00` or `01`. Each document and event of `dte-sv` contains it, and it is what the
   business signed.

**Environment not known:** a document of a different adapter that is older than migration 0013. No
adapter of this kind is published. The record keeps its value: Tala cannot decide, and a third state
would be necessary in each query. The release note tells operators with their own adapter to examine
those records before they export.

### 9. Admin

- **Account dialog:** when the owner selects production and `waitingTestDocuments` is more than 0:
  "3 test documents still wait. Switching to production closes them. They stay in the history and are
  never sent." The text comes from a pure function in `packages/admin/src/lib/fiscal-environment.ts`.
- **After the save:** "Switched to production. 3 test documents closed." It uses
  `closedTestDocuments`, because sales can occur while the dialog is open.
- **List and order card:** a "Test" label on test documents when the account is in production, the
  label "Closed", and no action for a document of the other environment.
- **History of an order:** "Invalidate" for a document that was replaced and is not invalidated. The card
  of the order acts on the replacement, so without this action a person who follows the review item
  would invalidate the wrong document.
- **Exports card:** one sentence that says which environment the files contain.

### 10. The reason of an invalidation by hand

`POST …/{id}/invalidate` always sent the reason `rescinded` and no replacement. For a replaced
original this was not correct: the sale is still valid, and a different document stands for it. Now:

- **With an accepted replacement in the same environment:** the reason `error`, and the replacement.
  The authority receives the same as from the second step of a reissue.
- **Without one:** `rescinded` and no replacement, as before. A replacement that waits, or that is
  rejected, invalidated or in the other environment, does not count. A credit or debit note is not a
  replacement.
- **More than one accepted replacement:** the newest, by `issuedAt`. This occurs after a second
  reissue of the same original. The review item (decision 7) names the same one, if no replacement
  was replaced itself. A refund also acts on the newest document.
- **How:** one query in `invalidateDocument`, with `inEnvironment`. `invalidateRow`, the adapter
  interface and `dte-sv` do not change. A full refund and the reissue send what they sent before.
- **Rejected:** a reason in the request. A person could select one that does not agree with the
  documents, and each client would need the new field.

## Validation

All tests use the mock of Hacienda or an adapter in memory. No test contacts Hacienda, sends mail, or
uses a real certificate, key or taxpayer number. Certificates come from `makeTestCertificate`.

Test titles start with the identifier of the scenario, so that one command runs one scenario:

| Scenarios | Command |
|---|---|
| A1, B3, C1 to C5, D1 to D5, E1 to E4, F1 to F13, G1 to G4 | `pnpm --filter @talajs/api exec vitest run test/fiscal-environment.test.ts -t "<id> "` |
| A2, A3, D6 | `pnpm --filter @talajs/db exec vitest run src/fiscal-environments.test.ts -t "<id> "` |
| B1, B2, C6, F8 with the amounts of the export, F10 and F11 with the document that the mock receives, and G1 with control numbers | `pnpm --filter @talajs/dte-sv exec vitest run test/worker/environments.test.ts -t "<id> "` |
| D1 (text of the dialog), F8 (action in the history) | `pnpm --filter @talajs/admin exec vitest run --project node src/lib/fiscal-environment.test.ts` |
| All | `pnpm check`, and `openspec validate separate-tax-environments --strict` |

Run `pnpm install` and `pnpm build` first. This command finds adapter calls that go around the guard. It
must print nothing. Before the change it prints 10 lines.

```sh
grep -nE '\b(adapter|contingency|exporter)\.(transmit|sign|invalidate|attachments|defer|report|send|results|run)\(|adapter\.adjust as' \
  packages/api/src/domain/fiscal.ts
```

The adapter in memory records the environment of the document and of the account for each call. E1
and E2 use a promise in the adapter to hold a sale or a send open; they do not use a fixed wait.

### Faults that the validator must seed

Seed one fault, run the tests, and remove it. At least one named test must fail.

| Fault | Must fail |
|---|---|
| 1. Remove `inEnvironment` and the guard from `runExport` | B1, B2, B3 |
| 2. Make `sameEnvironment` always return true | C1, C3, C5 |
| 3. Remove `inEnvironment` from the queries of `resolveContingency` | C2 |
| 4. Remove `CONTINGENCY` from `WAITING` | D1, D2, D5 |
| 5. Do not call `closeWaitingTests` in `PUT /fiscal` | D2, E1 |
| 6. Do not call it in the sweep | D5 |
| 7. Change manual to automatic before the close, without `inEnvironment` | D3 |
| 8. Write the contingency or accepted result without the expected status | E2 |
| 9. Replace `FOR SHARE` in `issueForOrder` with a normal read | E1 |
| 10. Write the session without the check of the environment | E4 |
| 11. Permit the change back to test while documents wait | F1 |
| 12. Read a missing `production` as `false` | F3 |
| 13. Return without a review item for a production refund in test | F4 |
| 14. Use the same counter for both environments | G1, G2 |
| 15. Start the test counter at 0 when the old counter exists | G2, G3 |
| 16. Delete the old counter also when production documents exist | G3 |
| 17. Remove the correction from migration 0027 | A2 |
| 18. Remove the comparison from the mock | C6 |
| 19. Do not call `reviewReplacedOriginals` in `PUT /fiscal` | F6, F7, F8 |
| 20. Do not close the item in `originalInvalidated` | F7, F8 |
| 21. Call `invalidateRow` and not `invalidateReplaced` in `reissueDocument` and `recordResult` | F6, F7 |
| 22. Always send `rescinded` and no replacement in `invalidateDocument` | F10 |
| 23. Accept only replacements with the status `ACCEPTED` in `reviewReplacedOriginals` | F12 |
| 24. Use `reviewOnce` for each original in `reviewReplacedOriginals` | F13 |

### What a build VM needs

| Tool | Version |
|---|---|
| Linux | Ubuntu 24.04, as in CI. Playwright packages do not install on 26.04 yet. |
| Node | 24 (`.node-version`) |
| pnpm | 11.22.0 (`packageManager`) |
| Postgres | 17, as in CI. The database name contains `test`. Set `TALA_TEST_DATABASE_URL`. The tests delete the `tala` and `tala_auth` schemas. |
| anvil | Foundry `stable`. Only `@talajs/usdc` uses it, in `pnpm check`. |
| Chromium | The build of Playwright 1.65.1: `pnpm --filter @talajs/register exec playwright install --with-deps chromium`. Only the register and admin tests use it. |
| OpenSpec | 2.5.0 |

The VM needs the network for the installation only. It needs no secret.

## Risks / Trade-offs

- **A lock on the sale path.** A sale waits while `PUT /fiscal` has the lock. That transaction has
  only database work; the certificate check comes before it.
- **Old code reads `CLOSED`.** During a deploy, old code fails on a closed document. Operators run
  the migration, deploy, and only then change an account to production.
- **Rollback.** After documents are closed, release 0.22 cannot read them. To go back, an operator
  must first give those rows a different status. The release note says this.
- **An account that changed before this release and has no production document yet.** Its first
  production number continues after the test numbers, because the counter moves only at a change. The
  number is unique, and the owner can change to test and back to start at 1.
- **Numbers after a wrong old record.** With an adapter that is not published, a production document
  recorded as test can let the counter start again. Decision 8 gives the check.

## Follow-up (not in this change)

These gaps are not caused by the environments. They exist in release 0.22 also:

- **A reissue that does not complete while the account stays in production.** The authority does not
  answer the invalidation (503) or refuses it (422). The user gets the error, but no review item
  exists, and the sale counts two times.
- **A replacement that is not accepted immediately.** When a sweep, a contingency batch or a resend
  gets it accepted later, nothing invalidates the original. Only `recordResult` does the second step.
- **A second reissue of the same original** is permitted while its first replacement is valid. Then
  two replacements are valid.
- **A refund of such a sale** invalidates only the newest document.
- **A replacement that was itself replaced** is invalidated, so it is not an accepted replacement. If
  the first original is still valid then, an invalidation by hand sends `rescinded` for it, although
  the review item (decision 7) names the newest valid document.
- **An original that the authority already invalidated** (the answer was lost) cannot be recorded
  directly. The owner must change to manual sending and back, and sales in that time wait also.
- **The review item of a refund in the other environment (F4)** is closed by a person in the queue,
  not by the invalidation.

Other work:

- **An open review item keeps its text.** If the replacement that it names is replaced or invalidated
  later, the item still names it. The next change does not correct the item.
- **An answer that comes before the change** does not contain the text of the item: the reissue failed
  while no item existed.
- Ask for a new password and certificate at the change. Now the account keeps the test password until
  the owner types a new one, and the reverse on a change back.
- `runExport`, `downloadDocuments` and a `storeId` filter: for a manager with a store limit, the limit
  replaces the requested store. The result contains all stores of that manager.
- A start number for a business that issued production documents with other software.
- A label "test" in the file name of an export that was made in test.
- `packages/dte-sv/README.md` says in one place that credit notes do not exist, and in another that
  they do.
