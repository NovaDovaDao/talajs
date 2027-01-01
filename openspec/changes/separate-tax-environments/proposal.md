# Proposal: keep test and production tax documents apart

Ticket: BAD-63.

## Why

A business first issues tax documents in the test environment of its tax authority. Then it changes
to production. Tala records the environment of each document, but almost no code reads it. Thus:

- A tax return export can contain test sales.
- Test documents that wait at the change are sent with the production account. The authority does
  not permit this.
- A rejected test document that is sent again becomes a production document with a test number.
- Test and production take numbers from the same counter.

## What Changes

- **One rule, in one module:** a document belongs to the environment that issued it. Tala sends,
  changes, counts and exports a document only when the account is in that environment.
- **Export:** it contains only documents of the current environment of the account.
- **Change to production:** the admin shows how many test documents wait. The change closes them.
  A closed document gets the new status `CLOSED`, stays in the history, and is never sent.
- **Change back to test:** Tala refuses it while production documents wait to be sent. It occurs
  only when the request contains `production: false`.
- **Numbers:** each environment has its own counters. Production numbers that exist do not change.
- **Data:** the migration corrects the environment of old `dte-sv` documents from the document
  itself.
- **Invalidation by hand:** for a document with an accepted replacement, the authority receives the
  reason `error` and the replacement, as from a reissue.
- **API additions:** `production` on a tax document, `waitingTestDocuments` and
  `closedTestDocuments` on the account, and `CLOSED` in the document status.
- **Mock authority:** it refuses a document that is sent to the wrong environment, as the real
  authority does.

## Capabilities

### New Capabilities

- `tax-environments`: how tax documents of the test and production environments stay apart: sending,
  changes, exports, numbers, and the change from one environment to the other.

### Modified Capabilities

None. The repository has no OpenSpec specifications yet.

## Impact

- **`@talajs/db`:** migration `0027_fiscal_environments.sql`. Operators must run `tala-db migrate`
  before they deploy.
- **`@talajs/contracts`:** the additions above. A client with a closed list of statuses must accept
  `CLOSED`.
- **`@talajs/api`:** `domain/fiscal.ts`, a new module `domain/fiscal-environment.ts`, and the
  comments of the `FiscalAdapter` interface. The signature of the interface does not change.
- **`@talajs/dte-sv`:** the mock, and the receipt text of a closed document.
- **`@talajs/admin`:** the account dialog, the documents list and the order card.
- **No change:** the register, the MCP server and the code of the example worker.
- **BAD-65** builds after this change and uses the same module.
