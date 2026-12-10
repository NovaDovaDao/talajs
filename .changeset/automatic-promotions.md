---
'@talajs/contracts': minor
'@talajs/api': minor
'@talajs/mcp': minor
'@talajs/admin': minor
---

Automatic promotions that don't depend on payment, plus happy hours and better use counting.

- **Promotions that apply by themselves.** An automatic promotion no longer needs a payment condition. Without one ("10% off pastries", "a free croissant with three lattes") it's worked out again each time the order's lines change. Once a payment has started, the order's promotions stay as they are. If staff void a free item, it stays off.
- **Happy hour.** A new `schedule` condition limits a promotion to certain days of the week and times of day, in the store's time zone. The time window can run past midnight.
- **Use limits.**
  - Automatic promotions can have a use limit too.
  - An order refunded in full gives its use back.
  - An open order that nobody has touched for a day stops holding a use.
- **Reports.**
  - Each promotion now reports `discountMinor`, the total it has taken off orders, and the admin shows it.
  - `GET /reports/sales?groupBy=discount` breaks the period down by promotion and by manual discount reason.
- **Sync.** Promotions are now part of the sync pull feed, as the new `promotion` entity, so registers can price them offline. Sync clients should skip entities they don't recognise.
- **MCP.**
  - New `list_promotions` tool.
  - New `propose_promotion_change` tool to create, change, pause, resume or archive a promotion, confirmed like other proposals.
  - `sales_summary` can group by discount.
