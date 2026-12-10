---
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/admin': minor
---

End-of-day close-out. `GET /reports/close-out?storeId&date` covers one store's business day: sales, payments by type, the cash the drawer should hold, discounts and voids by person, and tabs still open. `POST /reports/close-out` records the cash counted, and the difference shows as short or over. The record goes in the activity log. The admin has a new **Close out** page for managers (`g e`) with a day picker and a print button.
