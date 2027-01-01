# @talajs/api

Tala's HTTP API as a Hono app you mount in your own Cloudflare Worker.

```ts
import { createTalaApp } from '@talajs/api'
import { cloudflareAccess } from '@talajs/api/auth/cloudflare-access'
import { serviceToken } from '@talajs/api/auth/service-token'
import { createDb } from '@talajs/db'

const tala = createTalaApp<Env>({
  db: (env) => createDb({ url: env.HYPERDRIVE.connectionString }),
  auth: [
    serviceToken({ token: (env) => env.TALA_SERVICE_TOKEN }),
    cloudflareAccess({ teamDomain: (env) => env.ACCESS_TEAM_DOMAIN, audience: (env) => env.ACCESS_AUD }),
  ],
})

app.route('/tala', tala)   // OpenAPI document at /tala/openapi.json
```

## CPU per request

Cloudflare's free plan allows 10 ms of CPU per request. Tala shares one database client per isolate and opens a connection only when a request queries, so requests it turns away (no token, a bad shop key, an unknown route, a CORS preflight) cost about as much as a static file. The public shop menu is cached in memory for up to 15 s while the shop takes orders, and answers `If-None-Match` with `304`. Measured locally in `wrangler dev` (including about 1.4 ms of wrangler's own proxy): a 401 1.6 ms, a cached menu 1.6 ms, `GET /me` 1.7 ms, the orders list 8.8 ms. Production CPU is several times higher than on a laptop, so signed-in requests that query (lists, orders) may still go over 10 ms on the free plan. Details: [`docs/design/worker-cpu.md`](../../docs/design/worker-cpu.md).

## Auth

Auth adapters are tried in order, and the first one that recognises a request decides who is calling.

| Adapter | Credential | Identity |
|---|---|---|
| `auth.adapter` from [`@talajs/auth`](../auth) | Session cookie from built-in sign-in (Better Auth) | `ba:<user id>`, with verified email and name |
| `cloudflareAccess` | `Cf-Access-Jwt-Assertion` (verified against your team's keys and AUD) | lower-cased email (verified), or `service-token:<client id>` |
| `oidc` | `Authorization: Bearer <JWT>` from any OIDC provider | `sub` (configurable), with `email`, `email_verified` and `name` claims |
| `serviceToken` | `Authorization: Bearer <shared secret>` | the platform `service` identity |

Built-in sign-in is the easy path for merchants and staff; Access, OIDC and service tokens suit operators, automation and businesses with their own identity provider. To write your own adapter, implement `{ name, authenticate(c) → Identity | null }`. Set `email` and `emailVerified` on the identity if you can: invitations match on them.

## Tenancy and roles

Every resource lives under `/v1/tenants/{tenantId}`. A staff identity is admitted only through an active **membership** in that tenant. Non-members get `404`, so tenant ids can't be probed. Handlers receive only a tenant-scoped database client.

- `STAFF`: read the catalog; add customers and notes; adjust stock.
- `MANAGER`: write the catalog, stock levels and per-store settings; archive customers.
- `MANAGER` can also see the team and invite `STAFF` to their own stores.
- `OWNER`: change and remove members, invite anyone, read the audit log. A tenant always keeps at least one owner.
- A member can be limited to particular stores (`storeIds`).
- The `service` identity provisions tenants (`POST /v1/tenants`) and acts as OWNER anywhere.

## Team: invitations, PINs and the audit log

```ts
createTalaApp<Env>({
  db,
  auth,
  invitations: {
    acceptUrl: (token, env) => `${env.PUBLIC_ORIGIN}/admin/invite/${token}`,
    mailer: (env) => resend({ apiKey: env.RESEND_API_KEY, from: 'Café <hello@cafe.example>' }),
  },
  allowSelfServeTenants: false,   // true: anyone with a verified email can create a business
})
```

- **Invitations.** `POST …/invitations { email, role, storeIds }` emails a link that works once, for 7 days, and only for that email.
  - `GET /v1/invitations/{token}` previews it without signing in, showing the business, role and masked email.
  - `POST /v1/invitations/accept { token }` joins. It requires a signed-in identity whose **verified** email matches; otherwise `403 email_mismatch` or `email_unverified`.
  - Re-sending issues a new link. Without a mailer, the response includes the link for you to share.
- **Self-serve businesses.** With `allowSelfServeTenants`, a person with a verified email may `POST /v1/tenants` without `ownerSubject` and becomes its owner, up to `maxTenantsPerPerson` (default 3).
- **Register PINs.** `PUT …/memberships/{id}/pin { pin }` works for your own PIN, a manager resetting staff, or an owner for anyone. Registers check PINs at `POST …/sync/pin`. See [`docs/sync-protocol.md`](../../docs/sync-protocol.md) §6 for the lockout and why PINs only attribute offline.
- **Connected apps.** `GET …/connections` lists the OAuth grants for the business (MCP clients such as Claude, from `@talajs/auth`): who connected each, the app, its scopes, and when it was last used. `DELETE …/connections/{id}` disconnects one at once. Owners only.
- **Audit log.** `GET …/audit-log` lists invitations, membership changes, PINs, settings, assistant proposals and app connections, newest first. Managers and owners.

## Conventions

- Lists are keyset-paginated: `?limit=&cursor=`, returning `{ data, nextCursor }`.
- `DELETE` archives a record and `POST …/restore` restores it. Archived records are hidden unless `?includeArchived=true`.
- Errors look like `{ error: { code, message, details? } }`. `code` is one of `ErrorCode` in `@talajs/contracts`, for example `validation_error`, `unauthenticated`, `forbidden`, `not_found`, `conflict`, `invalid_reference`, `insufficient_stock`, `email_mismatch` or `invalid_pin`.
- Every response is validated against its schema in `@talajs/contracts` before it is sent.

## Orders, payments and refunds

- `POST /orders` opens an order or tab. Lines snapshot catalog data and take stock when they're added. Voids put stock back.
- Every mutation bumps `version`. Send `expectedVersion` to make an edit conditional.
- **Cash** is built in. Other methods need a `PaymentAdapter` (`createTalaApp({ payments: [myAdapter] })`):
  - Tala records the payment as `PENDING`.
  - It then calls `adapter.charge` outside any transaction and stores the outcome.
  - Adapters must be idempotent on `paymentId` and `refundId`.
- **Refunds** (managers only) cover part or all of a successful payment. Named lines can have their stock put back, and a line is never restocked twice.
- **Tables** (design: [`docs/design/tables.md`](../../docs/design/tables.md)): managers set up `/floor-sections` and `/floor-tables` (`TABLE`, `BOOTH` or `SEAT`, seats, an optional `grid` spot). `GET /stores/{id}/floor` returns sections, tables, every open tab with its server and balance, and the store's staff to hand tabs to. Orders take `tableId`; `PATCH /orders/{id}` also changes `tableId` and `staffProfileId`.
  - `POST /orders/{id}/move-lines` moves lines to another open tab or a new one (`to: { orderId }` or `{ newTab: { tabName, tableId } }`). Stock stays taken, manual line discounts go with the lines, and automatic promotions are worked out again on both. It's refused while a payment is in progress, for a promotion's free items or lines with points or a code, and if the tab would be left overpaid.
  - `POST /orders/{id}/merge` puts every line on `intoOrderId` and voids this tab with `mergedIntoId` ("Merged into …"). It's refused if the tab has payments or a manual discount on the whole tab. Merged tabs don't count as voids at close-out. The `order.voided` event carries `mergedIntoId`.
  - `POST /orders/hand-off` gives tabs to another server (`staffProfileId`, or null).

## Events, receipts and the queue

Changes write domain events (`order.completed`, `order.voided`, `payment.succeeded`, `payment.failed`, `refund.succeeded`, `loyalty.changed`, and for online orders `order.placed`, `order.paid`, `order.ready`, `order.canceled`) to an outbox table in the same transaction. Once the request succeeds, their ids are sent to a Cloudflare Queue:

```ts
import { createTalaApp, createTalaConsumer, redeliverEvents } from '@talajs/api'
import { resend } from '@talajs/api/email/resend'

const tala = createTalaApp<Env>({ db, auth, events: { queue: (env) => env.TALA_EVENTS } })

export default {
  fetch: app.fetch,
  queue: createTalaConsumer<Env>({
    db,
    receipts: { mailer: (env) => resend({ apiKey: env.RESEND_API_KEY, from: env.RECEIPTS_FROM }) },
    hooks: { async onEvent(event, env) { /* your integrations */ } },
  }),
  // Cron Trigger: re-queue events whose send failed or that ran out of retries.
  async scheduled(_c, env, ctx) { ctx.waitUntil(redeliverEvents({ db: db(env), queue: env.TALA_EVENTS })) },
}
```

- **Delivery:** the consumer processes each event until it succeeds once, retrying with backoff. `hooks.onEvent` is at least once, so key side effects on `event.id`.
- **Receipts:** when an order with a customer email completes, a receipt is emailed once. `order.receiptSentAt` records the send, and the Resend `Idempotency-Key` covers a crash before it's recorded. Pass `receipts.render` to use your own layout. Set `mailer` to `null` to turn receipts off.
- **Online order emails:** pass `orders: { mailer }` (the receipts mailer works) to email online orders' customers: pay to confirm, one reminder after a failed or expired checkout, paid, ready, and canceled. Each is sent once per order. Pass `orders.render` for your own layout.
- **Without a queue:** events still land in the outbox and nothing is lost.

See `examples/worker` for the full wiring (queue, dead-letter queue, cron).

## Online ordering

Sell some items online, paid before they're made and picked up at the counter (design: [`docs/design/online-ordering.md`](../../docs/design/online-ordering.md)).

- **Channels** (`/channels`, managers): each has a `publishableKey` and sells every item (`allItems`) or an allow list (`itemIds`). `POST /channels/{id}/rotate-key` replaces the key.
- **Stores** take online orders when `onlineOrders` is on, within `onlineHours` (in the store's time zone). `onlinePrepMinutes` is how long "as soon as possible" takes, and later pickup times are offered every `onlineSlotMinutes`.
- **The shop API** is public, for websites calling from the browser, with the channel's key in `x-tala-key` and CORS open:
  - `GET /v1/shop/stores/{store}/menu`: the items this channel sells there, whether it's taking orders, pickup times and ways to pay.
  - `POST /v1/shop/orders`: priced by Tala. The order awaits payment until `paymentDueAt`: 15 minutes, or 30 minutes before a later pickup.
  - `GET /v1/shop/orders/{token}` and `POST /v1/shop/orders/{token}/pay {provider}`, by the order's status token, with no key.
- **Paid** means the order's successful payments cover the total, however they came. Then it shows on the register and the kitchen screen, and staff use `POST /orders/{id}/ready`, `/picked-up` (completes it) and `/cancel-online` (refunds through the payment module and emails the reason).
- **Unpaid orders** are canceled by `sweepOnlineOrders(db, { payments, encryptionKey })` from a Cron Trigger, and when their status page is opened after the due time. Their stock goes back.

Release 2 (design: [`docs/design/online-ordering-2.md`](../../docs/design/online-ordering-2.md)):

- **Partner channels:** a channel has `displayName`, `theme` (`accent`, `accentText`, `surface`, `text`, `radius`, `logoShape`), `logoUrl` (https) and `siteUrl`, served with the menu as `channel`, with `channel.title`: the display name alone, else the business's name, plus the store's when there are several. The order's status (`ShopOrder.theme`) and checkout (`CheckoutView.theme`) carry the channel's theme too. Partners get the shop API alone at `/v1/shop/openapi.json`; the guide is [`docs/shop-api.md`](../../docs/shop-api.md). Orders filter by `channelId` (or `none` for sales in the store), and `GET /reports/sales?groupBy=channel` reports sales per channel.
- **Other days:** `onlineDaysAhead` (0 to 14) offers pickup on later days within the hours. The menu's `days` lists each day's times. An order for a later day is paid within 24 hours, and the kitchen screen shows it from the start of its day.
- **Codes, points and tips** go on a placed order waiting for payment: `POST /v1/shop/orders/{token}/code`, `POST …/points` (signed in as the order's customer), `DELETE …/discounts/{id}`, and `tipMinor` on `…/pay` when the store sets `onlineTipPercents`.
- **Customer accounts:** pass `shopAccounts: { mailer }` to `createTalaApp`. Customers sign in with a 6-digit code by email (`POST /v1/shop/sign-in`, then `/sign-in/verify`) and send the token as `x-tala-customer` to `GET`/`PATCH /v1/shop/me`, `GET /v1/shop/me/orders` and `POST /v1/shop/me/sign-out`. Codes and tokens are stored only as hashes. The code is emailed from the request, not the queue, so it never lands in the outbox or a webhook. `renderSignInEmail` is the default layout; pass `shopAccounts.render` for your own.

- **Ways to pay** on the menu are the payment modules with a `checkout` whose `status` says `READY`. A module's "ready" answer is trusted for 60 seconds per business (any other answer is asked again on the next request), and a check that throws or takes over 3 seconds keeps the last answer (and is logged with the module and the reason), so one failed call to a provider doesn't close the shop. Only a definite "not set up" or "needs funds" does. Paying, online or at the register, asks again, and a module that's really down answers `error.payOptionGone`.

The `<tala-shop>` widget in `@talajs/admin` is a ready-made storefront for this API.

### Languages

Customers can order in their own language (design: [`docs/design/shop-i18n.md`](../../docs/design/shop-i18n.md)). English is built in; other languages are packs (`ShopLocalePack` from `@talajs/contracts`) you pass in. The admin README's "Languages" section shows how to write one.

- **`locale` on orders and sign-ins:** `POST /v1/shop/orders` and `POST /v1/shop/sign-in` take an optional `locale`, a BCP 47 tag like `es` or `es-SV` (the widget sends its own). It's stored canonical, and a tag that isn't one is a `400`. Orders return it as `locale` (`ShopOrder`, `Order`), and so does the checkout view.
- **Emails** follow the stored locale, falling back key by key (`es-SV`, `es`, English):

  ```ts
  import { es } from './locales/es'   // your pack

  createTalaApp({ /* … */ shopAccounts: { mailer, locales: [es] } })   // sign-in emails
  createTalaConsumer({ /* … */ orders: { mailer, locales: [es] } })    // online order emails
  ```

  A custom `render` gets `locale` in its data. `renderOnlineEmail(data, { locales })` and `renderSignInEmail(data, { locales })` are the defaults.
- **Texts and errors** keep their English `message` and stable `code`, and add `messageCode`, a key in the catalog, with `messageValues` (for example `"code": "not_found", "messageCode": "error.code.unknown", "messageValues": { "code": "NOPE" }`). The menu has `messageCode` beside `message` when it isn't taking orders. Translate `messageCode` in your client with `createTranslator(locale, { packs }).code(messageCode, messageValues)`, and show `message` when it returns null.

## Item pictures

Pass `images` to store pictures of items. Tala keeps one original per picture and makes each size the first time it's asked for:

```ts
const tala = createTalaApp<Env>({ db, auth, images: { storage: (env) => r2Images(env.IMAGES_BUCKET, env.IMAGES) } })
```

- **Uploading.** `POST /items/{id}/images` takes the picture itself as the body: JPEG, PNG, WebP or AVIF, up to 10 MB, managers only. The type and size are read from the file, not the header.
- **Changing and removing.** `PATCH …/images/{imageId}` changes the description (`alt`) or moves the picture (`position` 0 makes it the main one). `DELETE` removes it.
- **Serving.** Items list their pictures in `images`, main one first, each with a public `url`. Append `?w=96|256|512|1024|1600` for a size. AVIF or WebP is picked for browsers that take them.
  - Responses are cached for a year (`immutable`): a replaced picture gets a new id and URL.
  - A removed picture may still be served from caches for a while.
- **Without `images`,** items have no pictures and uploads answer 501.
- **Where links point.** Picture URLs use the API's own address. Set `images.publicUrl` to serve them from somewhere else.

`ImageStorage` is in [`docs/adapters.md`](../../docs/adapters.md). The example worker has an implementation for R2 and Cloudflare Images.

## Loyalty points

Each business can run a points program (`GET`/`PUT /loyalty`, owners change it). It's off until an owner turns it on. The rules follow the Deloco protocol's loyalty facet, so the program can move on-chain later. Design: [`docs/design/loyalty.md`](../../docs/design/loyalty.md).

- **Earning.** A completed order with a customer on it earns points on what was paid, tips excluded. This includes orders synced from offline registers. Regulars earn faster (tiers by completed orders), and a referred customer's first qualifying order gives them a welcome bonus and their referrer points.
- **Spending.** `POST /orders/{id}/loyalty` takes an amount off an open order with the customer's points. It's online only. The points come back if the discount is removed (`DELETE /orders/{id}/discounts/{discountId}`) or the order voided.
- **Refunds** take back points in proportion to the money refunded, so a balance can go below zero.
- **Reading.** `Customer.loyaltyPoints` is the balance. `GET /customers/{id}/loyalty` has the history, and managers adjust it with `POST /customers/{id}/loyalty/adjustments`. Orders carry `customer` (with the balance) and `loyalty` (`{ earned, redeemed }`).
- **Events.** Each change emits `loyalty.changed` with `{ customerId, entryIds }`.

## Checkout links

Payments the customer completes (a QR code or a link, like USDC or Wompi) carry `checkoutUrl`: the customer's checkout page plus the payment's token. By default it's `/pay/<token>` on the API's host. Serve that page with `serveCheckout` from [`@talajs/admin`](../admin#the-customers-checkout-page), or build your own on `GET/POST /v1/checkout/{token}`.

```ts
createTalaApp<Env>({ db, auth, checkout: { url: '/checkout' } })                    // a path on this host
createTalaApp<Env>({ db, auth, checkout: { url: (env) => env.CHECKOUT_ORIGIN } })   // or a full URL
```

`checkoutToken` is still there for clients that build the link themselves.

## The customer's tax document page

A customer who gives no email downloads the tax document of a sale from a page of the API, `GET /v1/public/documents/{token}`, with no sign-in. Each sale that gets a tax document gets its own link, `documentPage.url` on the order, and the register shows it as the first QR code of the receipt. The page is plain HTML in Spanish and English, with no script. It says the state of the document, and gives the PDF and the JSON (`…/pdf`, `…/json`) once the tax authority stamped it. It says nothing about the customer, the items or the amounts: those are only in the files.

```ts
createTalaApp<Env>({
  db,
  auth,
  fiscal,
  documents: { url: (env) => `${env.PUBLIC_ORIGIN}/tala/v1/public/documents` },
})
```

**Whoever has the link has the document.** It's random (128 bits) and has no end date, because the document must always be available. `POST /orders/{id}/document-link` (managers) replaces it, and the old one stops at once. It also makes the first link of a sale from before the page. The token is only in `documentPage`: keep it out of your own logs and exports.

What the operator must do:

- **One permanent HTTPS address.** It's printed on receipts, so a host that changes breaks them. All businesses of the deployment share it. Set `documents.url` when the API answers on more than one host: without it, the link has the host of the request. After a business closes, its page must stay for at least 60 business days (El Salvador).
- **Outside Cloudflare Access,** and outside anything else that asks for a sign-in.
- **Logs.** Tala never logs the token, but Workers Logs record the URL of each request. Cloudflare redacts a part with 32 hexadecimal digits, and calls that a heuristic. To keep URLs out of them, turn invocation logs off in `wrangler.jsonc`; your own `console` lines stay:

  ```jsonc
  "observability": { "enabled": true, "logs": { "invocation_logs": false } }
  ```

  Look at what else records URLs: Logpush, the zone's analytics, and any proxy or log service in front of the Worker. Tala can't change those.
- **Traffic:** 60 pages and 30 files a minute for each IP address, counted in the database.

**Your own fiscal adapter:** set `language`, and check two methods. `attachments` must work from the document alone: for the page, `account.secrets()` rejects and there's no session. The lines of `receipt` are public, so they can't name the customer.

## Terminals and offline sync

Registers pair with a one-time code and then use their own token (`tala_t_…`), which is checked before your auth adapters. They push offline sales to `/sync/push` and pull catalog changes from `/sync/pull`. Conflicts and anything odd land in the review queue (`/review-items`). The protocol is in [`docs/sync-protocol.md`](../../docs/sync-protocol.md).
