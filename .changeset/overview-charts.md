---
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/admin': minor
---

Charts on the Overview, for managers.

- **The day at a glance.** Today's sales, orders, average order and tips, each compared with the same weekday last week up to the same time of day.
- **Charts.**
  - Today's sales by hour, against a typical day: the average of the last four of that weekday.
  - Sales for each of the last 14 days.
  - Busy hours: average orders by weekday and hour over four weeks.
  - Best sellers over the last 7 days.
  - How people paid today.
- **Tables too.** Each chart has a table view for exact numbers.
- **API.** All of it comes from one request, `GET /reports/overview?storeId=`, which needs a manager or above. Days follow the store's time zone and day cut-off.
