# Online ordering, release 2

Status: **built** (2026-12-16), on `feat/online-ordering-2`. Release 1: [`online-ordering.md`](online-ordering.md).

Release 2 opens channels to partners, and gives customers what release 1 left out: other days,
promo codes and points, tips, and accounts.

## 1. Decisions (2026-12-16)

1. **Partner channels.** A partner (a hotel, an office building, a marketplace) gets its own
   channel and key, and either embeds `<tala-shop>` or calls the shop API. The API is documented
   for them (`docs/shop-api.md`, and its own OpenAPI document). Each channel has its own branding,
   and sales are reported by channel. Not in this release: prices per channel, commissions, and
   limits per key.
2. **Other days.** Each store says how many days ahead it takes orders (0 to 14; 0 keeps today
   only). As soon as possible is still today only.
3. **The order is the quote.** Codes, points and the tip are added to a placed order that's
   waiting for payment, so the API's existing rules (limits, combinations, overpayment) apply
   unchanged. The widget shows a review step between placing and paying.
4. **Spending points needs a signed-in customer.** Anyone can type an email; only its owner can
   spend its points. Earning stays as it is (points go to the email on the order).
5. **Customer accounts are per business, signed in with a code by email.** The email has a
   6-digit code, and a link when the channel has a website address. A code works on any site,
   including a partner's, without trusting a return address. Sessions belong to `tala`, not to
   staff sign-in (`@talajs/auth`), so a deployment without `@talajs/auth` has them too. The code
   is emailed from the request (`shopAccounts: { mailer }` on `createTalaApp`), as
   `@talajs/auth` sends magic links: through the outbox it would sit in `domain_event` and reach
   webhooks.
6. **Tips are a store setting:** up to three percentages (for example 10, 15 and 20) or off. The tip
   rides on the payment (`tip_minor`), as at the register, so tip reports include it.

## 2. Model (migration `0024_online_ordering_2.sql`)

### `channel` additions

| Column | Notes |
|---|---|
| `display_name` | What customers see. Falls back to the business's name. `name` stays the admin's label. |
| `theme` | `{ accent?, accentText?, surface?, text?, radius? }`, colors as `#rrggbb`. Checked by contracts. |
| `logo_url` | An `https://` address. Partners host their own logos, so nothing is uploaded. |
| `site_url` | The website the channel lives on. Sign-in links go there; nothing else depends on it. |

### `store` additions

- `online_days_ahead` (0): later days offered for pickup, within online hours.
- `online_tip_percents` (`int[]`, empty): the tips offered online. Empty means no tip step.

### `customer_sign_in` and `customer_session`

| Table | Columns |
|---|---|
| `customer_sign_in` | `id`, `tenant_id`, `channel_id`, `email`, `code_hash`, `attempts`, `expires_at` (10 minutes), `used_at` |
| `customer_session` | `id`, `tenant_id`, `customer_id`, `channel_id`, `token_hash` (unique), `expires_at` (90 days), `last_used_at`, `revoked_at` |

Codes and tokens are stored as SHA-256 hashes. Five wrong codes end a sign-in. Composite tenant FKs
as everywhere.

## 3. The shop API, added to

| | |
|---|---|
| `GET /v1/shop/stores/{store}/menu` | Adds `channel: { name, theme, logoUrl }`, `days: [{ date, slots }]`, `tipPercents`, `loyalty: { redemptionRate }` (when points can be spent online) and `accounts`. |
| `POST /v1/shop/orders` | `pickupAt` can be on a later day. The widget fills the contact from the account when signed in. |
| `POST /v1/shop/orders/{token}/code` | `{ code }`. While waiting for payment; a checkout under way is canceled, since the total changes. |
| `POST /v1/shop/orders/{token}/points` | `{ amountMinor }`, signed in as the order's customer. Points are taken at the redemption rate. |
| `DELETE /v1/shop/orders/{token}/discounts/{id}` | Takes a code or points off. Points go back. |
| `POST /v1/shop/orders/{token}/pay` | Adds `tipMinor` (0 by default), charged on top of the balance. |
| `POST /v1/shop/sign-in` | `{ email }`. Emails a code (and a link). Always answers 202, so it doesn't tell who has an account. |
| `POST /v1/shop/sign-in/verify` | `{ email, code }` → `{ token, customer }`. Creates the customer if the email is new. |
| `GET` / `PATCH /v1/shop/me` | Name, phone, marketing opt-in, points balance. `x-tala-customer: <token>`. |
| `GET /v1/shop/me/orders` | Their online orders with this business, newest first, paged. |
| `POST /v1/shop/me/sign-out` | Ends the session. |

The shop routes get their own OpenAPI document at `/v1/shop/openapi.json`, so partners see only
what they can call. Sign-in is limited to 5 codes per 10 minutes, per email and per IP.

## 4. Other days

- `pickupOptions` returns `days`: today and the next `online_days_ahead` days, each with its
  slots. As soon as possible is today only.
- **Payment window:** 15 minutes, or until 30 minutes before pickup, **at most 24 hours**. An
  order for next week is paid the day it's placed, so it doesn't hold stock unpaid for a week.
- **Stock** is taken when the order is placed, as in release 1.
- **Kitchen:** a paid order for a later day shows from the start of its pickup day.
- **Register:** the Online sheet splits into **Today** and **Upcoming**. The badge counts today's.
- **Emails** say the day: "Pickup Friday, December 18 at 10:30".

## 5. Codes, points and tips in the widget

After the pickup time, **Place order** leads to a review: the lines and totals, **Add a code**,
**Use points** (when signed in with enough points for the smallest step), the tip buttons
(None, 10%, 15%, 20%) and then the ways to pay. The tip is a percentage of the total after
discounts, rounded to the currency's minor unit.

## 6. Customer accounts in the widget

- **Sign in** at the top of the panel: email, then the code. Stored in `localStorage` per key and
  business. The link in the email opens `site_url#tala-sign-in=<code>&email=…`, and the widget
  signs in from the URL and clears it.
- Signed in: the checkout fills in the name, email and phone; **Your orders** lists past orders
  with **Order again**, which puts the lines still offered on this channel into the cart and says
  which aren't.
- **Sign out** ends the session on the server too.

## 7. Partner channels

- **Branding:** the menu carries the channel's display name, colors and logo. The widget uses them
  unless the page sets the `--tala-*` properties itself. The admin channel dialog gets the fields
  and a preview of the bag and the panel.
- **Reports:** sales grouped by `channel` (one row per channel plus "In store" for register sales).
- **Orders list:** a Channel filter and the channel's name on online orders.
- **Docs:** `docs/shop-api.md` for partners: keys, CORS, the flow, errors, and a full example with
  `fetch`.

## 8. Edge cases

| Case | What happens |
|---|---|
| A code is used up between the review and payment | It was counted when added; an unpaid order holds it until it's canceled. |
| Points are spent, then the order is canceled | They go back, as at the register. |
| A promotion ends while the order waits for payment | The discount stays; it was valid when added. |
| Online hours change after an order for next week is paid | The order stands. Staff can cancel and refund it. |
| A session's customer is archived or merged | The session stops working; signing in again finds the merged customer. |
| Someone asks for many codes for one email | 5 per 10 minutes; older codes stop working when a new one is sent. |

## 9. Still not included

Delivery, push notifications to the register, prices per channel, partner commissions, limits per
key, and passwords or social sign-in for customers.
