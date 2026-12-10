---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Change many prices at once, now or at a set time. **Run `tala-db migrate`** (migration `0018`), and add `sweepPriceChanges(db)` to your Worker's `scheduled` handler next to `sweepCheckouts` (scheduled changes apply when it runs).

- Admin → Items → Change prices: a category or the whole menu, raised or lowered by a percentage or an amount, rounded to 0.05, 0.10, … Every new price is shown before saving, and any can be left out. Scheduled changes are listed on Items until they apply, and can be canceled.
- New endpoints: `GET/POST /price-changes`, `DELETE /price-changes/{id}` (managers). Applied changes record the old prices and are audit-logged.
- `adjustPrice()` in `@talajs/contracts` does the arithmetic.
