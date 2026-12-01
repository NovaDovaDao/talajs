---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

A register for touch screens, and card payments taken on your own card terminal.

- **Admin Register**, rebuilt for phones up to landscape tablets:
  - the total and Charge are always in view (a bar at the bottom on phones and portrait tablets, a column on landscape tablets), and the item grid scrolls on its own;
  - items are added only on a deliberate tap: a scroll or a long press that starts on a tile never adds, and each add can be undone;
  - the item sheet is sized for fingers: 48px options with prices on their own side, big buttons for short pick-one groups, and required groups must be chosen before Add;
  - category chips in one row, search as you type, and a row of the most sold items;
  - tabs, split tender (cash with change, card, USDC) and an on-screen receipt;
  - **counter mode**: full screen without the admin's menus, remembered per device, keeping the screen on where the browser allows it. The Register opens with the sidebar collapsed.
- **External card payments:** `POST /orders/{id}/payments` with `external: true` (and an optional `reference`, such as the approval code) records a card payment taken on a terminal that isn't connected to Tala. It's stored with provider `external`; refunds of it are recorded the same way. Run `tala-db migrate` for migration `0007`.
