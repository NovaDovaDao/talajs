---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Manual discounts at the register. **Run `tala-db migrate`** (migration `0015`).

- Register → Pay → Discount: take an amount or a percentage off the whole order or one line, with a reason. Staff can give up to the business's limit (10% by default) on their own; above it, a manager enters their PIN to approve. Manual discounts can be removed before payment.
- Admin → Promotions → "Discounts at the register" (owners): the staff limit and the reasons staff pick from.
- New endpoints: `POST /orders/{id}/discounts` (403 `approval_required` with `details.limitBps` over the limit; send `approvalPin`) and `DELETE /orders/{id}/discounts/{discountId}`. Both are audit-logged.
- `order.discounts` entries gain `lineId` (null for the whole order), `kind`, `value` and `approvedBy`. Order-wide discounts are shared over the lines in proportion, so `line.discountMinor` and tax stay per line. `allocateDiscounts()` and `lineDiscountLabel()` are exported from `@talajs/contracts`.
- `Tenant` gains `staffDiscountLimitBps` and `discountReasons`.
