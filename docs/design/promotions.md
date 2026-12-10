# Promotions and discounts

Status: **built** (phases 1–2 and 3a in 0.9.0; phase 3b, §15, on 2026-12-10). The decisions on the
open questions are in §10. What's left waits for the POS app (§15, "Later").

The first promotion to support: **a free espresso with any order paid in full in USDC.** The design
covers the three kinds of discount a café needs, all on one model:

1. **Automatic promotions:** rules the business sets up in the admin ("when X, get Y").
2. **Promo codes:** the same rules, unlocked by a code the customer gives at the counter.
3. **Manual discounts:** a cashier or manager takes an amount or a percentage off a line or the
   whole order, with a reason.

## 1. Where things stand

- `order.discount_minor` exists, but nothing writes it. `priceOrder`
  (`packages/contracts/src/pricing.ts`) has no discount concept.
- `priceOrder` is the single pricing implementation, shared by the API and offline terminals. All
  discount math must live there (or next to it, in `contracts`) so a sale totals the same
  everywhere.
- `createPayment` charges against `totalMinor` minus what's already committed. A promotion that
  depends on the payment method has to change the total **before** the payment amount is set, or
  the customer pays full price and needs a refund.
- The DTE documents (`packages/dte-sv/src/documents.ts`) already have discount fields
  (`montoDescu` per line, `descuGravada`/`totalDescu` in the summary), all sent as `0` today.

## 2. Principles

- **Discounts are recorded per line.** Every discount ends up as an amount on specific order lines,
  including order-wide ones, which are allocated across lines. Tax, refunds, credit notes and
  reports then all work on lines, and the DTE gets `montoDescu` per line.
- **Tax is computed on the discounted amount.**
- **One pure engine.** `evaluatePromotions()` in `contracts` decides which promotions apply. The API
  runs it when it reprices; the offline register runs the same function on its synced copy of the
  promotions.
- **The discount records where it came from.** Each one points at its source (promotion, code,
  manual) and who applied or approved it, so reports and audits can answer "why was this free?".
- **Ids come from the client,** as everywhere else (UUIDv7), so applying a discount offline syncs
  idempotently.

## 3. Model

### `promotion`

| Column | Notes |
|---|---|
| `id`, `tenant_id` | |
| `name` | Shown on the receipt and the register: "Free espresso with USDC". |
| `trigger` | `AUTOMATIC` or `CODE`. |
| `code` | For `CODE`: unique per tenant, case-insensitive. |
| `conditions` | JSON, validated by a Zod union in `contracts` (§4). |
| `reward` | JSON, validated by a Zod union in `contracts` (§4). |
| `starts_at`, `ends_at` | Optional date range. |
| `schedule` | Optional days of the week and hours, in the store's time zone (happy hour). |
| `store_ids` | Null means every store. |
| `max_redemptions` | Optional total limit, mostly for codes. |
| `priority` | Order of evaluation when several apply. |
| `status` | `ACTIVE`, `PAUSED`; plus `archived_at`, `version`. |

Conditions and rewards are JSON rather than columns: new kinds are added in `contracts` without a
migration, and an older register ignores a kind it doesn't know (the promotion simply doesn't
apply there) instead of mispricing.

### `order_discount`

One row per discount applied to an order.

| Column | Notes |
|---|---|
| `id`, `tenant_id`, `order_id` | Client-generated UUIDv7. |
| `source` | `PROMOTION` or `MANUAL`. |
| `promotion_id`, `code` | For promotions; the code as entered. |
| `label` | Snapshot of the promotion's name, or the manual reason. |
| `line_id` | Set for a discount on one line; null for an order-wide one. |
| `kind`, `value` | `AMOUNT` (minor units) or `PERCENT` (basis points). |
| `amount_minor` | The resulting discount, kept up to date by reprice. |
| `applied_by`, `approved_by` | Actors. `approved_by` is set when a manager's approval was needed. |
| `removed_at`, `removed_by` | Discounts are removed, never deleted. |

### `order_line` additions

- `discount_minor`: the line's total discount, the sum of its share of every `order_discount`.
- `promotion_id`: set on a line **added by** a promotion (the free espresso), so removing the
  promotion removes the line too.

`order.discount_minor` becomes the sum of the lines' discounts.

## 4. Conditions and rewards (v1)

```ts
type Condition =
  | { kind: 'payment'; method: PaymentMethod; provider?: string }  // the whole balance, one payment
  | { kind: 'min_subtotal'; minor: number; excludeReward?: boolean }
  | { kind: 'contains'; target: Target; quantity: number }

type Reward =
  | { kind: 'free_item'; variantId: string; quantity: number }     // added if not already in the cart
  | { kind: 'percent_off'; bps: number; target: Target | 'order' }
  | { kind: 'amount_off'; minor: number; target: Target | 'order' }

type Target = { variantIds?: string[]; itemIds?: string[]; categoryIds?: string[] }
```

Every condition must hold, and each promotion applies at most once per order in v1.

**Free item:** if the cart already has a matching line, that line gets a 100% discount on
`quantity` units. If not, the promotion adds a line for the variant with `promotion_id` set and a
100% discount. Either way the line keeps its real price, so the receipt shows "Espresso $2.00,
promotion −$2.00", and stock is taken as for any sale.

**Stacking:**
1. Promotions apply in `priority` order.
2. A unit that's already discounted by one promotion isn't discounted again by another.
3. Manual discounts apply last, to what's left.
4. No line goes below zero.

## 5. Pricing

`priceOrder` gains discounts as input. `discountMinor` is a new field on `PricingLineInput`, and
`discounts` is a new list on `PricingInput` for the order-wide ones. In order:

1. Line gross = `(unit + modifiers) × quantity`, as today.
2. Line-level discounts are taken off each line, never more than the line's amount.
3. Order-wide discounts are allocated across the lines in proportion to their remaining amounts,
   largest remainder first (the same method that spreads tax today).
4. Tax per rate, on the discounted amounts, as today.

The result gains `discountMinor` per line and in total. The invariant stays
`subtotalMinor + taxMinor === totalMinor`; the subtotal is after discounts. `grossMinor` (before
discounts) is added for receipts.

## 6. The USDC promotion at the counter

The condition `{ kind: 'payment', method: 'CRYPTO', provider: 'usdc-base' }` only means anything
once the customer has chosen how to pay. The flow:

1. The cashier picks **USDC** on the register.
2. Before showing the QR code, the register asks the API for the order **as if paid this way**:
   `POST …/orders/{id}/payments` with a new `preview: true`, or the same call without it. The API
   evaluates promotions with the payment method in context. If one qualifies, it adds the reward
   (the free espresso line and its `order_discount`) inside the payment's transaction, reprices,
   and creates the checkout for the **new** total.
3. The register and the customer display show the free espresso before the customer pays.
4. If the checkout is **canceled, expires or fails**, the API removes the payment-conditional
   discounts and the lines they added (stock goes back) and reprices. The cashier then takes
   payment another way at full price.

**"Paid in full in USDC"** means: no other successful or pending payment on the order, and the
USDC payment covers the whole balance. A tab that has taken a cash payment doesn't qualify.

Offline: USDC needs the network anyway, so payment-conditional promotions are evaluated online
only. Every other promotion works offline from the synced copy.

## 7. Manual discounts

- A line or the whole order; an amount or a percentage; a reason is required (a short list the
  business sets up, plus "Other").
- **Limits:** per business, the most staff can give without approval (e.g. 10%). Above it, a
  manager must approve. Online, the approval is checked by role. Offline, PINs only attribute
  actions (§7.10 of `PLAN.md`), so an offline discount above the limit is accepted and sent to the
  review queue rather than blocking the sale.
- Audit-logged, and visible per staff member in reports.

## 8. Promo codes

- A `CODE` promotion applies when the code is entered at the register, and stays on the order as an
  `order_discount` with `code` set.
- `max_redemptions` counts completed orders. It's checked online when the code is entered and again
  at completion. An offline sale with a code that turns out to be over the limit is kept and goes
  to the review queue.
- Voiding the order or refunding it in full gives the redemption back.
- Per-customer limits need a customer on the order, and come later with online ordering.

## 9. Everything else it touches

| Area | Change |
|---|---|
| `contracts` | Zod for promotions, conditions, rewards and discounts; `evaluatePromotions()`; `priceOrder` discounts. |
| `db` | Migration `0014_promotions.sql`: `promotion`, `order_discount`, the `order_line` columns. A minor release (0.9.0), "run `tala-db migrate`". |
| `api` | Promotions CRUD; apply and remove discounts and codes; reprice runs the engine; `createPayment` evaluates payment conditions; expiry and failure remove them; settings for manual discount limits. |
| Sync | New `promotion` entity in the pull feed; new mutations `order.add_discount`, `order.remove_discount`, `order.apply_code`. |
| `register` | Discount and code buttons, discounts shown on the cart and receipt, the "free espresso" notice when choosing USDC; `RegisterData` gains matching methods. |
| `admin` | A Promotions page (create, pause, redemptions), manual discount settings, discounts on the order view. |
| `dte-sv` | `montoDescu` per line and the summary totals (`descuGravada`, `descuExenta`, `totalDescu`). Credit notes use discounted amounts. |
| Refunds | A refunded line refunds its discounted amount. Order-wide discounts were already allocated to lines, so this works as-is. |
| Reports | Discounts by promotion and by reason; redemptions; manual discounts per staff member. |
| `mcp` | Later: read promotions and their results; create and pause them as proposals. |

## 10. Decisions (2026-12-09)

1. **An order with only the reward doesn't qualify.** The free item never counts towards
   qualifying: the rest of the order must come to more than zero, and to at least the
   `min_subtotal` if there is one. There's no other minimum by default.
2. **One variant per promotion.** The customer doesn't choose (no "single or double" in v1). A
   variant whose item needs a choice (a required modifier group) can't be a reward.
3. **DTE: a free item is a line with a 100% `montoDescu`.** Built, and the documents validate
   against Hacienda's JSON schemas; still to confirm with the accountant before the first real
   promotion (`PLAN.md` §8).
4. **Manual discount reasons and limits:** decided in phase 2.
5. **Tips:** unchanged, on top of the discounted total.
6. **v1 payment conditions name a payment module** (e.g. `usdc-base`), not just a method. Only
   module checkouts (USDC, Wompi) show the reward before the customer pays; a cash promotion would
   change the amount after the register worked out the change.

## 11. Order of work

Each phase ends green in CI and can be released on its own.

1. **Foundation and the USDC promotion (0.9.0):** pricing with discounts, the tables, the engine
   with `payment` / `min_subtotal` conditions and the `free_item` reward, the payment flow in §6,
   the register and customer display, a basic Promotions page, DTE discount fields.
2. **Manual discounts (0.10.0):** line and order discounts, reasons, limits and approval, review
   queue for offline ones, reports per staff member.
3. **Codes and the rest of the rules (0.11.0):** `CODE` trigger, redemption limits, `contains`,
   `percent_off` / `amount_off`, schedules, redemption reports, MCP.

## 12. Phase 1 as built

- `@talajs/contracts`: `priceOrder` takes a `discountMinor` per line (`amountMinor` is what's
  taxed and charged); `planPromotions()`; `Promotion`, `CreatePromotion`, `UpdatePromotion`,
  `OrderDiscount`, `PaymentPreview`. `Order` gains `discounts`, its lines `discountMinor`.
- `@talajs/db`: migration `0014_promotions.sql` (`promotion`, `order_discount`).
- `@talajs/api`: `/promotions` (CRUD; managers write), `POST /orders/{id}/payment-preview`.
  `createPayment` applies payment promotions when one payment covers the whole balance, and takes
  the reduced balance (a client that sends the old balance is fine). Canceled, failed and expired
  payments remove them and void the free lines; a payment confirmed by hand keeps them. Emailed
  receipts and the DTE sale data carry the discounts.
- `@talajs/dte-sv`: `precioUni` before the discount, `montoDescu` per line, `totalDescu`; the PDF
  shows each discount.
- Admin: a Promotions page; the USDC dialog shows the reward and the reduced balance before the QR
  code; discounts on the order page. Register: discounts on the receipt.
- **Not yet:** promotions in the sync feed (a terminal can't take USDC offline anyway), the
  customer display, manual discounts (phase 2), codes and the other rules (phase 3).

## 13. Phase 2 as built

Phase 1 wasn't released before phase 2 was done, so both ship in 0.9.0.

- `@talajs/contracts`: `allocateDiscounts()` turns discount rules into amounts. Line discounts
  are applied first (promotions, then manual ones by time), then order-wide ones, which are shared
  over what's left on each line by largest remainder. Percentages are basis points, rounded half
  up. `lineDiscountLabel()` labels a line on receipts. `AddDiscount`; `OrderDiscount` gains
  `lineId`, `kind`, `value`, `approvedBy`; `Tenant` gains `staffDiscountLimitBps` (default 10%)
  and `discountReasons`.
- `@talajs/db`: migration `0015_manual_discounts.sql`. `order_discount.line_id` is nullable (null
  is the whole order) and amounts are recomputed from `kind` / `value` whenever the order changes.
- `@talajs/api`: `POST /orders/{id}/discounts` (staff; idempotent by id) and
  `DELETE /orders/{id}/discounts/{discountId}` (manual ones only). The limit applies to the
  total of manual discounts on the target, measured before promotions. Over it, the API answers
  403 `approval_required` and the request needs `approvalPin`, a manager's or owner's PIN,
  checked online and recorded in `approvedBy`. A discount that would leave the order overpaid is
  refused. Both actions are audit-logged.
- Register: a Discount sheet on the pay screen (target, percent or amount, reasons, and the PIN
  step), and each discount listed with a remove button. Admin: the staff limit and reasons, on the
  Promotions page (owners).
- **Not yet:** the offline `order.add_discount` sync mutation and its review queue (waits for the
  POS app; online registers are covered), discount reports per staff member and reason (the audit
  log has the data), and adding discounts from the admin order page.

## 14. Phase 3a as built: promo codes

- `@talajs/contracts`: `Promotion` gains `trigger` (`AUTOMATIC` | `CODE`), `code` and
  `maxRedemptions`. New condition `contains` (a target and a quantity, not counting units the
  reward makes free); new rewards `percent_off` (the order or a target) and `amount_off` (the
  order). A target lists variants, items and categories. `planPromotions()` plans discounts as
  `kind` / `value` rules and calls `onSkip` with the reason a promotion didn't apply.
  Automatic promotions still need exactly one payment condition; codes can't have one.
- `@talajs/db`: migration `0016_promo_codes.sql`. Codes are stored in capitals, unique per
  business (archived promotions keep theirs), and copied onto `order_discount.code`.
- `@talajs/api`: `POST /orders/{id}/codes` (staff). Unknown codes are 404; codes that don't apply
  are 422 with `details.reason`; used-up codes are 409. The limit counts open and completed
  orders with the promotion on them, with the promotion row locked, so two registers can't both
  take the last use. Entering a code twice changes nothing. Removing any of a code's discounts
  takes the whole code off and voids any free line it added.
- Register: a Code button and field on the pay screen, with the reason shown inline. Admin: the
  promotion form covers both triggers, the new rewards, "must include" and the use limit.
- **Not yet:** automatic promotions without a payment condition (happy hour, schedules,
  "always 10% off pastries"). They need the engine to run on every reprice and promotions in
  the sync feed, so registers price them offline. Also not yet: codes offline, giving a use back
  on a full refund, open orders that are never closed holding a use, per-customer limits,
  redemption reports and MCP tools.

## 15. Phase 3b as built: automatic promotions, schedules, reports

- **Automatic promotions no longer need a payment condition.** Without one ("10% off pastries",
  "a free croissant with three lattes") they're worked out again whenever an order's lines
  change online (`refreshPromotions` after creating an order, adding lines or voiding one):
  - What still applies the same way is left alone, so editing a tab doesn't pile up discount
    rows.
  - What changed comes off and goes on again.
  - Once a payment is under way the order's promotions are frozen, so what's been paid still
    matches the total.
  - A free item someone voided by hand counts as turned down, and isn't added back.
  - Payment promotions still apply only when the payment is taken (`planForPayment` plans just
    those).
- **`schedule` condition:** days of the week (0 = Sunday; none means every day) and a from–until
  time in the store's time zone. An until earlier than the from runs past midnight and counts as
  the day it started on. `inSchedule()` and `localClock()` in `@talajs/contracts`, pure (Intl),
  so a register works it out the same way. Codes can have one too ("This code isn't valid at
  this time of day.").
- **Use limits** (`maxRedemptions`, now for automatic promotions too):
  - Completed orders count, except ones refunded in full.
  - Open orders count while they've been worked on in the last day, so a cart abandoned on a
    register stops holding a use.
  - An automatic promotion with a limit locks its row while counting, as codes do.
- **Reports:**
  - `Promotion` gains `discountMinor`: what it took off completed orders, free items included.
    The admin shows it next to the orders count.
  - `GET /reports/sales?groupBy=discount` has a row per promotion (`promotion:<id>`) and per
    manual discount reason (`manual:<reason>`).
  - The day's close-out (`/reports/close-out`) has discounts by label and manual discounts by
    person.
- **Sync:** `promotion` is a new entity in the pull feed (created, changed, archived), so an
  offline register can price automatic promotions with `planPromotions`. Clients should skip
  entities they don't know.
- **MCP:**
  - `list_promotions`.
  - `propose_promotion_change`, with proposal operations `promotion.create`,
    `promotion.update` (including pause and resume) and `promotion.archive`. The proposal guard
    ignores the usage counts, which move with every sale.
  - `sales_summary` can group by discount.
- **Admin:**
  - The promotion form has "By itself", with "When paid with: any way of paying" or a payment
    module.
  - An "Only at certain times" switch with day toggles and times.
  - The use limit applies to every promotion.
- **Later** (each waits for the POS app, which is the first offline register):
  - The offline sync mutations for discounts and codes (`order.add_discount`,
    `order.apply_code`) and their review queue.
  - Codes entered offline.
  - Re-checking a code's limit when an order is completed.
  - Per-customer limits, which wait for customers on orders in online ordering.
  - Adding discounts from the admin's order page (the register covers it).
