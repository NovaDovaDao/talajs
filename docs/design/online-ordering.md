# Online ordering

Status: **release 1 building** (2026-12-15).

Customers order from the café's own website and pick up at the counter: as soon as possible, or
at a time later today. They pay online with whichever of the business's payment modules can take
a hosted checkout (USDC, Wompi). **Nothing reaches the counter or the kitchen until it's paid.**

## 1. Decisions (2026-12-15)

1. **Channels, an allow list.** As Medusa's sales channels: an item is sold on a channel only if
   it's been added to it (or the channel sells every item). A block list fails open: a new menu
   item would go online without anyone choosing that. The register isn't a channel in v1.
2. **A web component storefront** (`<tala-shop>`), dropped into any website like a chat widget,
   but as a shopping bag that jiggles when there's something in it. It reads the same public
   channel API a partner's site would use.
3. **Paid orders are accepted automatically** and go straight to the kitchen. Each store can pause
   online orders.
4. **Pickup: as soon as possible, or a time later today,** within the store's online ordering
   hours. "As soon as possible" is ready in about the store's preparation time.
5. **Payment: any payment module that's ready and has a hosted checkout.** Never cash or the
   card terminal, which need someone at the counter.
6. **Payment window:** an unpaid order holds its stock for 15 minutes (as soon as possible), or
   until 30 minutes before its pickup time (later today), and at least 15 minutes either way.
7. **Two releases.** Release 1: everything below. Release 2: partner keys documented and opened up
   (channels per partner, their own branding), and what release 1 leaves out (§9).

## 2. Model (migration `0023_online_ordering.sql`)

### `channel`

| Column | Notes |
|---|---|
| `id`, `tenant_id`, `name` | "Online" is created for each business the first time it's needed. |
| `publishable_key` | `pk_…`, unique across deployments' tenants. Public by design: it only reads the channel's menu and places orders on it. |
| `all_items` | Sells every item the store sells. Off by default. |
| `archived_at`, timestamps | |

`channel_item (tenant_id, channel_id, item_id)`: the allow list.

An item is offered online at a store when the channel sells it, the store sells it and it isn't
sold out there (`store_item.available`), and it isn't archived. The store's price applies.

### `store` additions

- `online_orders` (off by default): the store takes online orders now. The pause switch.
- `online_hours`: `[{ day: 0–6, from: "HH:MM", until: "HH:MM" }]` in the store's time zone. No
  hours means no online orders.
- `online_prep_minutes` (15): "as soon as possible" is ready this long after payment.
- `online_slot_minutes` (15): later-today pickup times are offered on this step.

### `order` additions

| Column | Notes |
|---|---|
| `channel_id` | The channel it came from (online orders only). |
| `fulfillment` | `AWAITING_PAYMENT` → `PAID` → `READY` → `PICKED_UP`, or `CANCELED`. Null for register sales. |
| `pickup_at` | Null for as soon as possible. |
| `payment_due_at` | When an unpaid order is canceled. |
| `paid_at`, `ready_at` | |
| `contact_email`, `contact_name`, `contact_phone` | Asked for first. The email is required. |
| `status_token` | The public status page's token (`/pay/order/<token>`). |
| `status_url` | The whole link, kept for emails sent from the queue (no request there). |
| `reminded_at` | When the "your payment didn't go through" reminder went out. |

`order.status` stays as it is: `OPEN` until it's picked up (`COMPLETED`, which issues the tax
document and earns loyalty points) or canceled (`VOIDED`, which puts stock back).

## 3. The public channel API

Under `/v1/shop`, with the channel's key in `x-tala-key` (or `?key=`), and CORS open to any
origin so a website can call it from the browser.

| | |
|---|---|
| `GET /v1/shop/stores/{store}/menu` | The store (by id or slug): name, whether it's taking orders now, the pickup times left today, the payment options; the categories and items offered, with variants, modifiers, prices and pictures. |
| `POST /v1/shop/orders` | `{ id?, storeId, lines, contact: { email, name?, phone? }, pickupAt \| null, marketingOptIn? }`. Prices are worked out by Tala, never trusted from the client. Answers the order with its `statusToken` and `statusUrl`. |
| `GET /v1/shop/orders/{token}` | The order as the customer sees it: lines, totals, state, pickup time, the payment under way and the payment options. Also works without a key (the status page). |
| `POST /v1/shop/orders/{token}/pay` | `{ provider }`. Starts a checkout for what's left to pay (canceling one under way), and answers its `checkoutUrl`. Only while `AWAITING_PAYMENT` and before `payment_due_at`. |

Errors say what to do next: "We stopped taking orders for today. Try again tomorrow.", "Croissant
just sold out. Remove it to continue."

## 4. The flow

```
menu → cart → email (first) → pickup time → POST /orders ─→ AWAITING_PAYMENT
  email: "Your order: pay to confirm" with the status link
  → pay → checkout page ─┬─ paid ──→ PAID (register alert, kitchen ticket; email: "We've got it")
                         │            → READY (email: "Ready for pickup") → PICKED_UP (completed)
                         └─ failed or expired ─→ email: "Your payment didn't go through" + link
                                                 → still unpaid at payment_due_at → CANCELED
                                                   (stock back; email: "We canceled it")
```

- **Paid** means the successful payments cover the total, however they came. A customer who
  pays at the counter after a failed checkout counts too.
- **Staff cancel a paid order** (out of milk): it's refunded through the payment module (or marked
  for a refund in the provider's dashboard, as for any refund) and the customer is emailed.
- **A payment that arrives after the order was canceled** goes to the review queue, as a late
  checkout payment already does.
- **The sweep** (`sweepOnlineOrders(db)`, from the Cron Trigger with `sweepCheckouts`) cancels
  orders past `payment_due_at`.

## 5. Emails

Sent by the queue consumer when `orders: { mailer }` is set (the receipts mailer can be reused),
idempotent per order and kind:

| Event | Email |
|---|---|
| `order.placed` | "Order 42: pay to confirm it", with the status link. |
| `payment.failed` (online, unpaid) | "Your payment didn't go through", with the link to try again. Once per order. |
| `order.paid` | "We've got your order", with the pickup time. |
| `order.ready` | "Your order is ready". |
| `order.canceled` | "We canceled your order", saying why, and that a refund is on its way if it was paid. |

The receipt still goes out at completion, as for any sale with a customer email.

## 6. The register and the admin

- **Register:** an **Online** button with a badge for paid orders waiting. A short sound when a
  new one arrives (it polls every 15 seconds while open). The list shows the pickup time, the
  name and the lines, with **Ready**, **Picked up** and **Cancel and refund**.
- **Kitchen screen:** online orders appear once paid, marked with the pickup time.
- **Admin:**
  - Channels: the items on each channel, "every item", the publishable key and the snippet to
    paste into a website.
  - Each store: online orders on or off, hours, preparation time and slot length.
  - Orders: online orders show their state, the contact and the pickup time.

## 7. The storefront: `<tala-shop>`

```html
<script type="module" src="https://cafe.example/shop/shop.js"></script>
<tala-shop key="pk_…" store="main-street" api="https://cafe.example/tala"></tala-shop>
```

- A floating bag button in a corner. It jiggles once a little after the page loads, and again
  every few seconds while the cart has something in it, with the count on a badge. No motion for
  people who ask their system for less (`prefers-reduced-motion`).
- A panel with:
  - the menu: categories, pictures and prices, and choices for items that have them;
  - the cart;
  - the checkout: email first, then name and phone, then "As soon as possible (about 15 min)" or
    a time today;
  - the payment buttons;
  - the order's status, kept up to date.
- The cart and the last order are kept in `localStorage`, so a reload or a return visit finds
  them.
- Shadow DOM and its own small styles, so the site's CSS doesn't leak in or out. Preact, one file,
  served by `serveShop` from `@talajs/admin`'s build with CORS open.
- The order status page is part of the checkout page (`/pay/order/<token>`), so email links work
  without the website.

## 8. Edge cases

| Case | What happens |
|---|---|
| The store closes, or online orders are paused, while someone's checking out | `POST /orders` refuses with a message. An order already placed can still be paid until its due time. |
| An item sells out between the menu and the order | Refused with the line's index; the widget offers to remove it. |
| An item sells out after it's ordered | It was taken from stock when ordered, so it's still theirs. |
| The pickup time is in the past by the time they pay | It's prepared as soon as possible, and the time shows as passed. |
| They close the tab before paying | The email has the link; a reminder follows a failed or expired checkout; canceled at the due time. |
| They pay twice (two tabs) | A new checkout cancels the one under way. If both still go through, the order is overpaid and the existing overpayment review applies. |
| Paid but never picked up | Stays `READY`. Staff can mark it picked up or cancel and refund. |
| Partner sites | Same API, their own key and channel (release 2). |

## 9. Not in release 1

Release 2 ([`online-ordering-2.md`](online-ordering-2.md)) adds partner branding and reports,
later days, codes, points, tips and customer accounts.

Delivery, tips online, customer accounts and saved details, promo codes and loyalty points spent
online (earning works), days other than today, prices per channel, partner commissions, rate limits
per IP for placing orders (the payment window bounds what an unpaid order can hold), and push
notifications to the register (it polls).
