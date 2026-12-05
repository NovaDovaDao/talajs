---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Prices that include tax, shown that way everywhere.

- **Orders remember their store's tax setting** (`pricesIncludeTax` on orders): changing a store's "prices include tax" setting no longer reprices orders that are already open. Run `tala-db migrate` for migration `0009`; existing orders take their store's current setting.
- **The register, receipts and receipt emails** show the total and "Includes tax" when prices include tax, instead of a subtotal plus tax. The admin's order page labels the figures "before tax" and "included".
- **`priceOrder` shares the tax over the lines** (`PricedLine.taxMinor`), proportionally and rounded so the lines add up exactly to the order's tax, for documents that list tax per line. It also returns `pricesIncludeTax`.
