---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Tables, checks and hand-offs for bars and table service. Run `tala-db migrate` (migration `0025`).

- **Tables and sections:** on the store page, add sections (the patio, the bar) and their tables, booths and bar seats. Click a square to place a table on a small grid, or leave it as a tile. The API is `/floor-sections`, `/floor-tables` and `GET /stores/{id}/floor`.
- **The floor at the register:** once a store has a table, Tabs opens the floor. Each table shows its tabs, what's due, how long it's been open and who's serving it. Tap a free table to start a tab there. There's a Mine filter, and bar tabs are listed below the tables. Kitchen tickets and the orders list show the table.
- **Move, merge, hand off:** from a tab, repeat the last round, move it to another table, move items to another check (or a new one for one guest), merge it into another tab, or give it to another server. At the end of a shift, "Hand off my tabs" gives them all at once. The API is `POST /orders/{id}/move-lines`, `/merge` and `/orders/hand-off`.
- **Split evenly:** the pay screen splits what's left between any number of guests and counts down as each one pays.
