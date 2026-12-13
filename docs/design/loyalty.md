# Loyalty points

Status: **built** (2026-12-13).

Customers earn points on what they spend at a business and spend them as a discount at the
register. The rules follow the Deloco protocol's `LoyaltyFacet` (`NovaDovaDao/deloco-protocol`)
so the program can move to it later. That makes sense once several businesses want to share one
set of points. Until then, the program lives in Postgres, one per business, like everything else
in Tala.

## 1. Why not Deloco now

Deloco earns points in its payment contract, so only on-chain (USDC) sales would count. It knows
customers by wallet address, and it would add an online step to the sale. Tala's customers are a
phone number or an email address, most sales are cash or card, and the register must be able to
sell offline. A ledger in Postgres covers every sale, and each change to it is an event that a
later Deloco adapter can mirror on-chain.

## 2. The rules (from Deloco)

| Deloco `RewardRule` | Tala `loyalty_program` | Meaning |
|---|---|---|
| `pointsPerUnit` | `points_per_unit` | Points per 1 whole unit of the order's currency spent ($1). |
| `redemptionRate` | `redemption_rate` | Points per 1 whole unit of discount. |
| `minimumSpend` | `minimum_spend_minor` | Orders under it earn nothing (no welcome or referral either). |
| `maxPointsPerOrder` | `max_points_per_order` | Cap on the points one order earns, before the welcome bonus. `0` = no cap. |
| `referrerBounty` | `referrer_bounty` | Points for the person who referred a customer, on that customer's first qualifying order. |
| `refereeWelcome` | `referee_welcome` | Points for the referred customer, on their first qualifying order. |
| `getMultiplier` (fixed 1.1× at 3, 1.25× at 10 orders) | `tiers` | Multipliers by completed orders, `[{ minOrders, multiplierBps }]`. Deloco's values are the default. |
| `isActive` | `active` | Off by default. |

**Defaults:** off; 10 points per $1; 200 points = $1 off (so 5% back); no minimum; no cap; no
referral points; tiers 1.1× from 3 orders and 1.25× from 10.

**Earning** happens when an order is completed (online or synced from an offline register), with
a customer on it and the program on:

```
spend   = total − refunded so far   (after discounts, points included; tips don't count)
points  = floor(spend × pointsPerUnit × multiplier / (10^digits × 10 000))
points  = min(points, maxPointsPerOrder)        (if there's a cap)
points += refereeWelcome                        (first qualifying order of a referred customer)
```

`multiplier` comes from the customer's completed orders at the business before this one, not
counting ones refunded in full. Integer points, rounded down.

**Spending:** at the register, with a customer on the order, the cashier takes points off as an
amount of money: `points = ceil(amount × redemptionRate / 10^digits)`. It becomes a discount on
the whole order (source `LOYALTY`, applied after promotions and manual discounts), and the points
come off the balance straight away, as Deloco's `redeemPoints` does. Taking the discount off,
voiding the order or changing its customer gives them back. If the discount ends up smaller
(a line was voided), the difference comes back when the order is completed.

**Refunds** take points back, as Deloco's `clawbackPoints` does:
- In proportion to the money refunded: half the order refunded, half its points back.
- A full refund also takes back the welcome bonus and the referrer's points.
- **Different from Deloco:** if the customer has already spent the points, their balance goes
  below zero and new sales pay it back. Deloco shrinks the refund instead. A business can always
  adjust a balance by hand.

## 3. Model (migration `0022_loyalty.sql`)

### `loyalty_program`

One row per business (`tenant_id` is the key), with the columns in §2. `tiers` is JSON, checked by
Zod in `contracts`.

### `loyalty_entry`

The ledger. A balance is the sum of a customer's entries; nothing is updated in place.

| Column | Notes |
|---|---|
| `id`, `tenant_id`, `customer_id` | |
| `kind` | `EARN`, `WELCOME`, `REFERRAL`, `REDEEM`, `RETURN`, `CLAWBACK`, `ADJUST`. |
| `points` | Signed: earning is positive, spending and taking back negative. |
| `order_id` | The order it's for. For `REFERRAL`, the referred customer's order. |
| `discount_id` | For `REDEEM` and `RETURN`, the order discount. |
| `spend_minor` | For `EARN`, the spend it was worked out on (refunds are proportional to it). |
| `note`, `actor`, `created_at` | `note` is required for `ADJUST`. |

A partial unique index on `(tenant_id, order_id, kind)` for `EARN`, `WELCOME` and `REFERRAL` makes
earning happen once per order, whatever retries or syncs do.

### Other changes

- `customer.referred_by_id`: who referred them (same business; not themselves).
- `discount_source` gains `LOYALTY`.

Spending locks the customer's row (`SELECT … FOR UPDATE`), so two registers can't spend the same
points.

## 4. API

| | |
|---|---|
| `GET /loyalty` | The program (staff). |
| `PUT /loyalty` | Change it (owners). |
| `GET /customers/{id}/loyalty` | Balance, lifetime points, completed orders, multiplier, and the entries, newest first (staff). |
| `POST /customers/{id}/loyalty/adjustments` | Add or take off points with a note (managers). |
| `POST /orders/{id}/loyalty` | Spend points on an order: `{ id, amountMinor }` (staff). Idempotent by `id`. |
| `DELETE /orders/{id}/discounts/{discountId}` | Also takes a points discount off. |

- `Customer` gains `loyaltyPoints` (the balance) and `referredById`. `CreateCustomer` and
  `UpdateCustomer` take `referredById`.
- `Order` gains `customer` (id, name, phone, email, balance) and `loyalty`
  (`{ earned, redeemed }` in points, once it has any).
- Orders take a customer through `PATCH /orders/{id}` (`customerId`), as they already could.
- A new event, `loyalty.changed` (`{ customerId, entryIds }`), after each change to a balance.
  It's what a Deloco adapter would listen to.

## 5. Register and admin

- **Register (pay screen):** a **Customer** button: search by name, phone or email, or add one
  (name, phone, email). The customer's name and points show on the pay screen. **Use points**
  offers the most the balance covers, up to what's left to pay, or a smaller amount. The receipt
  shows the points earned and the new balance.
- **Admin:** a Loyalty page under Customers for owners: on or off, the rates (shown as "5% back"),
  minimum spend, cap, tiers and referral points. Each customer's page shows the balance, the
  multiplier, the history, an **Adjust** button for managers, and who referred them.

## 6. Offline

Earning needs nothing from the register: the API works it out when the completed order arrives.
Spending points needs the balance, so it's online only, like promo codes. A sale never waits for
it.

## 7. Moving to Deloco later

- Customers would need a wallet, or an account at the platform that holds one for them.
- Mirror entries on `loyalty.changed`: `EARN`/`WELCOME`/`REFERRAL` as accruals, `REDEEM` as
  `redeemPoints`, `CLAWBACK` as `clawbackPoints`.
- Points are integers here and 1e18-scaled there; the rates in §2 map directly.
- Balances shared across businesses are the reason to move. Nothing here assumes that yet.

## 8. Not in this version

- Points in the sync feed and spending them offline.
- Tax documents: points are an order-wide discount, so the DTE shows them as `montoDescu` on each
  line like any other discount. The accountant should confirm this.
- Expiry, birthday bonuses, free-item rewards ("10th coffee free"; a promotion covers some of
  it), customer self-service balance lookup, MCP tools, and a loyalty report.
- Setting who referred a customer at the register (the admin does it).
