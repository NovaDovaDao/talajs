---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/dte-sv": minor
"@talajs/admin": minor
---
Test and production tax documents stay apart. A document belongs to the environment it was issued in, and Tala sends, changes and exports it only when the account is in that environment.

**Run `tala-db migrate`** (migration `0027`), then deploy, and only then change an account to production.

- **Exports** for tax returns contain only documents of the account's current environment. Before, a month could mix test and production sales.
- **Changing to production** closes the test documents that still wait to be sent: they stay in the history and are never sent. The admin says how many before you save. Accounts that are already in production get theirs closed by the next `sweepFiscal`.
- **Changing back to test** is refused while production documents wait, and only happens when the request says `production: false`. A `PUT /fiscal` without `production` now keeps the account's environment; before, it put the account back in test.
- **Numbers:** each environment has its own. Production numbers continue where they are. A business that has only tested starts production at 1. If an account changed to production before this release and has no production document yet, its first number continues after the test numbers; to start at 1, change it to test and back.
- **Refunding a production sale while the account is in test** makes a review item instead of sending anything.
- **Changing to test in the middle of a reissue**, when the replacement is accepted but Tala has no confirmation that the original was invalidated, makes a review item (reason `original_still_valid`), and the reissue's error says the same. Look up the original at the tax authority, then invalidate it once the account is back in production: the order's history in the admin has the button. That closes the item. The item also says what to do if the authority already invalidated it.
- **Invalidating a replaced document by hand** now gives the tax authority the reason `error` and names the accepted replacement, as a reissue does. Before, it said `rescinded`, as if the sale was undone. Documents without an accepted replacement still say `rescinded`.
- **API additions:** `production` on tax documents; `waitingTestDocuments` and, in the answer of `PUT /fiscal`, `closedTestDocuments` on the account; and a new document status, `CLOSED`. If your client has a closed list of statuses, add it.
- The mock of Hacienda in `@talajs/dte-sv` now rejects documents made for the other environment, as Hacienda does.

**To go back to 0.22** after documents were closed, first give those rows another status: 0.22 can't read `CLOSED`. Don't use one that is sent again (`PENDING`, `MANUAL`, `CONTINGENCY`); `VOIDED` is safe for test documents.

**If you wrote your own fiscal adapter:** the migration corrects the recorded environment of `@talajs/dte-sv` documents only. Documents of other adapters issued before 0.8 got the environment their account had when migration `0013` ran. Check `fiscal_document.production` on those before you export or change the account to production: a production document recorded as test could let production numbers start again. Sequence keys can't start with `@test/`.
