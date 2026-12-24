# The shop API, for partners

Take orders for a business that runs Tala from your own website or app: a hotel's room-service
page, an office building's portal, a marketplace. Customers order, pay online and pick up at the
counter. Design: [`design/online-ordering.md`](design/online-ordering.md) and
[`design/online-ordering-2.md`](design/online-ordering-2.md).

The quickest way is the ready-made widget: paste the snippet from the business's **Embed** button
and you're done. Read on to build your own.

## What you get from the business

- **A publishable key** (`pk_…`) for your channel. It's public by design: it reads your channel's
  menu and places orders on it, nothing else. Send it as `x-tala-key` (or `?key=`).
- **The API's address**, for example `https://cafe.example/tala`. Every path below starts there.
- **A store**, by its slug (`main-street`) or id.

The full reference is the OpenAPI document at `GET /v1/shop/openapi.json`. CORS is open to any
origin, so you can call it straight from the browser. There are no cookies.

## The flow

```
GET  /v1/shop/stores/{store}/menu            the menu, pickup times, ways to pay
POST /v1/shop/orders                          place the order → AWAITING_PAYMENT
POST /v1/shop/orders/{token}/code             optional: a promo code
POST /v1/shop/orders/{token}/pay              start a checkout → open checkoutUrl
GET  /v1/shop/orders/{token}                  follow it: PAID → READY → PICKED_UP
```

1. **Menu.** `accepting` says whether orders are taken now, and `message` says why not. Offer "as
   soon as possible" when `asap` is true, and the times in `days[].slots` (today first, then later
   days if the store takes orders ahead). Prices are in minor units (`450` is $4.50) in
   `store.currency`. `channel` has the name, colors and logo the business set for you;
   `channel.title` is what to call the shop (the display name, else the business's name, plus the
   store's when it has several). `payments` lists the ways to pay; a provider whose own check is
   briefly failing stays listed, and paying through it fails with `error.payOptionGone` if it's
   really down. While the shop takes orders, the menu can be up to 15 seconds old (prices
   are checked again when the order is placed). It comes with an `ETag`: send it back in
   `If-None-Match` and an unchanged menu answers `304` with no body.
2. **Place.** Send the lines (`variantId`, `quantity`, `modifierIds`), the customer's email (they
   get the link to pay and follow the order), and `pickupAt` (null for as soon as possible). Make
   an `id` (a UUIDv7) yourself and send the same one when you retry: you get the same order back.
   Tala works out the prices; it never trusts yours. Send `locale` (a language tag like `es` or
   `es-SV`) with the customer's language: the order's emails and status page use it when the
   business has added that language.
3. **Pay.** `POST /orders/{token}/pay { provider, tipMinor? }` with one of `payments[].provider`
   answers a `checkoutUrl`. If that way to pay has stopped working, it answers 422 with
   `messageCode: 'error.payOptionGone'`: offer the others. Open it in a new tab. Unpaid orders are canceled at `paymentDueAt`.
4. **Follow.** Poll `GET /orders/{token}` every few seconds while it's awaiting payment, and less
   often after. The same page is at `statusUrl`, and the customer's emails link to it.

```js
const api = 'https://cafe.example/tala/v1/shop'
const headers = { 'x-tala-key': 'pk_…', 'content-type': 'application/json' }

const menu = await (await fetch(`${api}/stores/main-street/menu`, { headers })).json()
if (!menu.accepting) throw new Error(menu.message)

const latte = menu.items.find((i) => i.name === 'Latte')
const order = await (
  await fetch(`${api}/orders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id: crypto.randomUUID(), // better: a UUIDv7
      storeId: menu.store.id,
      lines: [{ variantId: latte.variants[0].id, quantity: 1, modifierIds: [] }],
      contact: { email: 'guest@example.com', name: 'Room 204' },
      pickupAt: menu.asap ? null : menu.days[0].slots[0],
    }),
  })
).json()

const { checkoutUrl } = await (
  await fetch(`${api}/orders/${order.statusToken}/pay`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ provider: menu.payments[0].provider }),
  })
).json()
window.open(checkoutUrl, '_blank')
```

## Codes, points and tips

All three change an order that's waiting for payment. Starting a new one cancels the checkout under
way, since the total changes.

- `POST /orders/{token}/code { code }` and `DELETE /orders/{token}/discounts/{id}`.
- `POST /orders/{token}/points { amountMinor }`: signed in as the order's customer (below), when
  `menu.loyalty` isn't null. `loyalty.redemptionRate` points make one whole unit of discount.
- `tipMinor` on `/pay`, when `menu.tipPercents` isn't empty. Offer those percentages of `totalMinor`.

## Customer accounts

When `menu.accounts` is true, customers can sign in with a code by email:

1. `POST /sign-in { email }` answers 202 and emails a 6-digit code. It answers the same whether or
   not the email has an account.
2. `POST /sign-in/verify { email, code }` answers `{ token, expiresAt, customer }`. Keep the token
   like a password, and send it as `x-tala-customer`.
3. `GET /me` (details and points), `PATCH /me` (name, phone, news opt-in), `GET /me/orders`
   (newest first, with the variant and choice ids to order again) and `POST /me/sign-out`.

A token works for 90 days, only with this business. If the business gave your channel a website
address, the email also has a link to it ending in `#tala-sign-in=<code>&email=<email>`; read
those, verify, and remove them from the address bar.

## Errors

Errors are `{ "error": { "code", "message", "details"?, "messageCode"?, "messageValues"? } }`.
Show `message` to the customer: it says what to do next, in English. To show it in another
language, `messageCode` is its key in the `ShopMessages` catalog (`@talajs/contracts/i18n`), with
`messageValues` for the parts that change; the menu's `messageCode` does the same for `message`.
See [`docs/design/shop-i18n.md`](design/shop-i18n.md).

| Status | `code` | When |
|---|---|---|
| 401 | `unauthenticated` | The key isn't valid (rotated or archived), or the customer's sign-in ended. |
| 409 | `not_accepting` | The store stopped taking orders. Show the message. |
| 409 | `insufficient_stock` | `details.index` is the line that's run out. |
| 422 | `item_unavailable` | `details.index` is the line no longer sold here. Offer to remove it. |
| 422 | `validation_error` | With `details.path: ['pickupAt']`, the time is gone: load the menu again. |
| 429 | `too_many_requests` | Wait for `retry-after` seconds. Sign-in allows 5 codes per 10 minutes. |

## Limits

Per IP address: 120 reads and 20 orders, payments or changes a minute. Prices per channel,
commissions and limits per key aren't available yet.
