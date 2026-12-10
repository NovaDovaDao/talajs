---
"@talajs/contracts": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Anyone on the team can mark an item sold out, and back on sale, at their store. Prices still need a manager.

- Register: press and hold an item (or right-click it) → Mark sold out. Sold-out items stay on screen, greyed out at the end; tap one to put it back on sale.
- Admin → Items: the "On sale at <store>" switch now works for staff too.
- New endpoint: `PUT /stores/{id}/items/{itemId}/availability` (`{ available }`, staff). It's audit-logged (`item.availability`), and Activity now also names promotion and discount changes.
- `RegisterData` gains an optional `availability.set(itemId, available)`.
