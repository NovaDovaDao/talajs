---
'@talajs/db': minor
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/admin': minor
---

Kitchen and bar screen. `GET /kitchen?storeId` lists recent orders with lines still to make, the longest waiting first. A tab's second round shows up as a new ticket with just the new lines. `POST /kitchen/prepared` marks lines made, or brings them back. The admin has a new **Kitchen** page (`g k`) that updates every few seconds. Tap a line when it's made, or tap Done for the whole ticket. Tickets turn amber after 8 minutes and red after 15. Each screen can show only some categories, so the bar and the kitchen each see their own.

This release has a migration: run `tala-db migrate`.
