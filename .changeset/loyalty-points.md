---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Loyalty points. Customers earn points on what they spend and spend them at the register. The rules follow the Deloco protocol: points per unit spent, a redemption rate, a minimum order, a cap per order, faster earning for regulars, and referral points. Run `tala-db migrate` (migration `0022`).

- Turn it on under Customers → Loyalty in the admin (owners). It's off until then.
- At the register, the pay screen has **Add customer** (search, or add someone new) and **Use points**. The receipt shows the points earned.
- Each customer's page shows their points, the history and who referred them. Managers can adjust a balance with a note.
- API: `GET`/`PUT /loyalty`, `GET /customers/{id}/loyalty`, `POST /customers/{id}/loyalty/adjustments` and `POST /orders/{id}/loyalty`. `Customer` gains `loyaltyPoints` and `referredById`. `Order` gains `customer` and `loyalty`. Discounts can have the source `LOYALTY`. There's a new event, `loyalty.changed`.
- Refunds take points back in proportion, so a balance can go below zero.
