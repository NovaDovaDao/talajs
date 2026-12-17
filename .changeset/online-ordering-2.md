---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Online ordering, release 2: partner channels, orders for another day, codes, points, tips and customer accounts. Run `tala-db migrate` (migration `0024`).

- **Partner channels:** give a channel its own shop name, colors, logo and website. `<tala-shop>` uses them. Partners get a guide (`docs/shop-api.md`) and the shop API alone at `/v1/shop/openapi.json`. Sales by channel are on the Online channels page and in `GET /reports/sales?groupBy=channel`, and the orders list has a "Sold on" filter and column.
- **Orders for another day:** each store can take orders up to 14 days ahead. They're paid within a day, show under Upcoming on the register, and reach the kitchen screen on their day.
- **Codes, points and tips:** after placing an order, customers can add a promo code, spend their points (signed in) and leave a tip from the store's percentages, then pay.
- **Customer accounts:** pass `shopAccounts: { mailer }` to `createTalaApp`. Customers sign in with a code by email, and see their points and past orders with "Order again".
