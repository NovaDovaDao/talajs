# Tables, checks and tab hand-offs

Status: **built** (2026-12-19), on `feat/tables`.

A small bar with table service: a bar, a few tables, booths and lounge chairs, and a bartender
who is often the waiter too. Tabs exist (an open order with a name), but finding the right one,
splitting it, moving it and handing it over are what slow the counter down.

## 1. The pain, and what this answers

| Pain | Answer |
|---|---|
| Finding the tab: "Mike", "Mike 2", "red shirt" in one long list | **Tables.** The register opens a floor of tiles; tap Booth 3 to continue its tab. Bar tabs without a table stay by name. |
| Splitting at the end: "I had the beers, she had the wine" | **Split by item** (selected lines to a new check at the same table) and **split evenly** (N payments, each a fair share of what's left). |
| Guests move, tabs merge, shifts end | **Move** a tab to another table, **move lines** between tabs, **merge** two tabs, **hand off** one tab or all of yours to someone else. Every tab shows its server. |
| Forgotten tabs | Tiles show open or free, how long, who, and what's due. Old tabs turn amber, then red (as tab ages already do). Close-out already counts open tabs. |
| Another round | Repeat the tab's last round, or chosen lines, in one tap. |

Not here: **holding a card against walkouts** (no payment module can place a hold yet), seat
numbers and courses (too much for a small room), reservations.

## 2. Decisions

1. **Configuration, not a drawing tool.** Sections and tables are rows: name, kind (table, booth,
   seat), seats, order. A table may also have a spot on a small grid (row, column, width,
   height), and the register lays such a section out with CSS grid, a rough picture of the room.
   No canvas library; a drag-to-arrange editor (`react-grid-layout`) could later write the same
   columns.
2. **A table can have several checks.** Splitting by item opens a second tab at the same table.
3. **The tab's server is `order.staff_profile_id`**, set to whoever is on the register when it's
   opened (as today). Handing off changes it, and the audit log keeps who did what.
4. **Moving lines carries their own discounts** (a line discount goes with its line). A free item
   a promotion added stays with its promotion. Promotions are worked out again on both tabs.
5. **Refused while it would break the money:** no move or merge while a payment is under way,
   or when the tab left behind would be overpaid ("refund a payment first").
6. **Merging** moves every line into the other tab and closes the empty one as merged
   (`merged_into_id`, voided with "Merged into …"). Close-out doesn't count it as a void. A tab
   with payments or a discount on the whole tab can't be merged away: merge the other way.
7. **Online, like discounts and customers.** The floor is an optional part of `RegisterData`
   (`floor?`). Selling, adding to a tab and paying still work as before; the offline POS app can
   add the floor over its sync later.

## 3. Model (migration `0025_tables.sql`)

`floor_section (tenant_id, id, store_id, name, position, archived_at)`, name unique per store.

`floor_table (tenant_id, id, store_id, section_id, name, kind, seats, position, grid_row,
grid_col, grid_w, grid_h, archived_at)`: `kind` is `TABLE`, `BOOTH` or `SEAT`; the name is unique
per store; the grid spot is all-or-nothing (row and column together, 1 to 24; width and height 1
to 6).

`order.table_id` (nullable, same store), `order.merged_into_id` (nullable, another order).

## 4. API

| | |
|---|---|
| `/floor-sections`, `/floor-tables` | CRUD, managers write. Archived tables keep their history. |
| `GET /stores/{id}/floor` | Sections, tables, the open tabs (with table, server, age, last round, due), and the store's staff to hand off to (names only, clocked-in first: listing staff profiles is for managers). Staff. |
| `POST /orders` and `PATCH /orders/{id}` | Take `tableId`. `PATCH` also takes `staffProfileId` (hand off) |
| `POST /orders/hand-off` | `{ orderIds, staffProfileId }`: several tabs at once, for the end of a shift. |
| `POST /orders/{id}/move-lines` | `{ lineIds, to: { orderId } \| { newTab: { id, tabName, tableId? } } }`: answers both tabs. |
| `POST /orders/{id}/merge` | `{ intoOrderId }`: answers the tab that's left. |

## 5. The register

- **Tabs → the floor.** With `floor`, the Tabs button opens the floor: one block per section, and
  **Bar tabs** for tabs without a table. A filter shows only **Mine**. A free tile starts a tab
  there (opened with the first items, named after the table). A table with one check opens it;
  with more, a choice of checks, or a new one.
- **The tab's actions**, from the tab bar above the cart: **Another round**, **Split**, **Move to
  table**, **Move items**, **Merge**, **Hand off**. Choosing lines is a list with checkboxes.
- **End of shift:** **Hand off my tabs** on the floor sends all of yours to one person.
- **Split evenly** at payment: "Split 3 ways" sets the amount to a third of what's left, and
  counts down as each person pays.

## 6. The admin

- Each store's page: **Floor**, the sections and their tables, with a small grid to place a table
  by clicking a cell.
- Orders: the table on the order and in the list; the kitchen ticket says the table.
