---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
"@talajs/dte-sv": minor
---

Tax documents: manual transmission and the authority's test stage.

- **Manual transmission** (`PUT /fiscal` with `transmission: "manual"`): documents are built, numbered and signed as usual, then wait (new status `MANUAL`) for someone to send them to the authority by hand. Download one document's files (`GET /fiscal-documents/{id}/download`, a zip or one `file`) or everything waiting (`GET /fiscal-documents/download`, a folder per document), then record the answer (`POST /fiscal-documents/{id}/result`: the authority's response as JSON, a stamp, or a rejection with reasons, which goes to the review queue). Invalidations wait the same way; recording one accepted invalidates its document, and an accepted replacement invalidates the original. Switching back to automatic sends whatever is still waiting.
- **Test-stage progress** on `GET /fiscal` (`testProgress`) while the account is in test: accepted documents per kind against what the authority requires (adapters' `testRequirements`).
- **Simulated outage** (`POST /fiscal/outage`, test environment only): the authority is treated as down for some minutes, so documents go into contingency and are then reported and sent as in a real outage. `POST /fiscal/sweep` sends what's due now.
- `GET /fiscal-documents?relatedId=` lists events about documents. Adapters implement `sign`, and may add `downloads`, `parseResponse` and `testRequirements`.
- **`@talajs/dte-sv`**: the files to send by hand (the DTE JSON, signed with `firmaElectronica`, and the body for Hacienda's API), reading Hacienda's pasted answer, and the test minimums: 90 facturas, 75 comprobantes de crédito fiscal, 5 invalidations and 5 contingency events.
- **Admin → Tax documents**: Sending (automatic or by hand), test-stage progress with "Ready to request production", outage controls, a "To send" list with Download and Record result. The order's document shows its history.
- Run `tala-db migrate` for migration `0013` (add-only: a status value, two account columns, a document column).
