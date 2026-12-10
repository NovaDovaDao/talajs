---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Low-stock warnings, and pinned items on the register. **Run `tala-db migrate`** (migration `0017`).

- Inventory: give a stock item a "Reorder at" level. At or below it, it shows as running low (amber) here and on the Overview; "Needs restocking" lists what's out or low, and those come first. `StockLevel` gains `reorderAt`; `isLow()` is exported from `@talajs/contracts`.
- Items: managers can pin items to the register's Popular row at their store; pinned items come before the best-sellers. `StoreItem` gains `pinned` (`PUT /stores/{id}/items/{itemId}` leaves it as it is when omitted).
