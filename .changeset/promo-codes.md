---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Promo codes, and more kinds of promotion. **Run `tala-db migrate`** (migration `0016`).

- Admin → Promotions → New promotion → "With a promo code": a code (case doesn't matter), and optionally how many times it can be used. Uses count open and completed orders; voiding an order gives its use back.
- Rewards can now be a percentage off (the whole order, an item, or a category) or an amount off the order, as well as a free item. Any promotion can require the order to include something ("2 croissants").
- Register → Pay → Code: enter a code; if it doesn't apply, the register says why (minimum spend not reached, expired, used up, …). The X takes a code off again, with any free item it added.
- New endpoint: `POST /orders/{id}/codes`. `DELETE /orders/{id}/discounts/{discountId}` also removes codes. `Promotion` gains `trigger`, `code` and `maxRedemptions`; `OrderDiscount` gains `code`. `planPromotions()` plans the new rewards and reports why a promotion was skipped.
