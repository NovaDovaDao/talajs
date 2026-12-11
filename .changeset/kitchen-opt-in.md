---
'@talajs/db': minor
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/admin': minor
---

The kitchen screen is now turned on per store. Run `tala-db migrate` (migration `0020`).

- **Off by default,** for new stores and existing ones. A store that doesn't use a kitchen screen no longer piles up tickets that are hours old.
- **Turning it on.** Managers turn it on under Stores, or from the Kitchen page. The screen starts with what's sold from then on, never a backlog. Turning it off and on again starts from scratch.
- **API.**
  - `Store` has `kitchenSince`, the time the screen was turned on, or `null` while it's off.
  - `kitchenScreen: true | false` on store create and update turns it on or off.
  - `GET /kitchen/tickets` returns `enabled: false` and no tickets while it's off.
- **Admin.** The Kitchen menu item only shows for stores that have the screen on.
