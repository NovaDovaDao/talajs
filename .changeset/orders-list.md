---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

The orders list: filters, sorting, totals and CSV export.

- **`GET /orders` filters** by business days (`from`, `to`, in each store's time zone and cut-off: a sale counts on the day it was completed), refunds (`refund=any|full|partial|none`), how it was paid (`method`, `paymentTypeId`, `provider`), who sold it (`staffProfileId`), customer, tax document (`fiscalStatus`, `fiscalKind`), total (`minTotal`, `maxTotal`) and a search (`q`: order number, tab, customer name or email, tax document number). It **sorts** by `opened`, `closed`, `number` or `total`, ascending or descending, and each row says who sold it, the customer, how it was paid and its tax document.
- **`GET /orders/totals`**: count, subtotal, tax, total, tips, refunds and net for everything a filter matches, per currency.
- **`GET /orders/export`** (managers): the filtered list as CSV, in each store's local time.
- **Admin → Orders & tabs**: search, day presets (today, yesterday, this week, this month, last month, custom), a filters sheet, sortable columns you can hide (remembered per device), a totals row and Export CSV. The filter lives in the URL, so a view can be bookmarked or shared.
- Orders keep their refunded total (`refundedMinor`). Run `tala-db migrate` for migration `0012` (add-only: a column, backfilled from refunds).
