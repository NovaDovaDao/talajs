---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/dte-sv": minor
"@talajs/admin": minor
---

Promotions, starting with rewards for paying a certain way: for example, a free espresso with any order paid in full with USDC. **Run `tala-db migrate`** (migration `0014`).

- Admin → Promotions: choose the payment module, the free item, and optionally a minimum spend and dates. The register's checkout dialog shows the reward and the reduced balance before the QR code.
- The reward applies when one payment covers the whole balance that way, and comes off if the payment is canceled, fails or expires. An item already in the cart becomes free (extras are still charged); otherwise it's added.
- Discounts are recorded per order line (`order.discounts`, `line.discountMinor`) and tax is on the discounted amount. `priceOrder` takes a per-line `discountMinor`.
- New endpoints: `/promotions` and `POST /orders/{id}/payment-preview`.
- `@talajs/dte-sv`: line discounts as `montoDescu` (the price before the discount in `precioUni`), and in `totalDescu`; the PDF shows them.
