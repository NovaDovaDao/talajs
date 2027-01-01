# @talajs/api

## 0.23.0

### Minor Changes

- 71b718d: Test and production tax documents stay apart. A document belongs to the environment it was issued in, and Tala sends, changes and exports it only when the account is in that environment.
  
  **Run `tala-db migrate`** (migration `0027`), then deploy, and only then change an account to production.
  
  - **Exports** for tax returns contain only documents of the account's current environment. Before, a month could mix test and production sales.
  - **Changing to production** closes the test documents that still wait to be sent: they stay in the history and are never sent. The admin says how many before you save. Accounts that are already in production get theirs closed by the next `sweepFiscal`.
  - **Changing back to test** is refused while production documents wait, and only happens when the request says `production: false`. A `PUT /fiscal` without `production` now keeps the account's environment; before, it put the account back in test.
  - **Numbers:** each environment has its own. Production numbers continue where they are. A business that has only tested starts production at 1. If an account changed to production before this release and has no production document yet, its first number continues after the test numbers; to start at 1, change it to test and back.
  - **Refunding a production sale while the account is in test** makes a review item instead of sending anything.
  - **Changing to test in the middle of a reissue**, when the replacement is accepted but Tala has no confirmation that the original was invalidated, makes a review item (reason `original_still_valid`), and the reissue's error says the same. Look up the original at the tax authority, then invalidate it once the account is back in production: the order's history in the admin has the button. That closes the item. The item also says what to do if the authority already invalidated it.
  - **Invalidating a replaced document by hand** now gives the tax authority the reason `error` and names the accepted replacement, as a reissue does. Before, it said `rescinded`, as if the sale was undone. Documents without an accepted replacement still say `rescinded`.
  - **API additions:** `production` on tax documents; `waitingTestDocuments` and, in the answer of `PUT /fiscal`, `closedTestDocuments` on the account; and a new document status, `CLOSED`. If your client has a closed list of statuses, add it.
  - The mock of Hacienda in `@talajs/dte-sv` now rejects documents made for the other environment, as Hacienda does.
  
  **To go back to 0.22** after documents were closed, first give those rows another status: 0.22 can't read `CLOSED`. Don't use one that is sent again (`PENDING`, `MANUAL`, `CONTINGENCY`); `VOIDED` is safe for test documents.
  
  **If you wrote your own fiscal adapter:** the migration corrects the recorded environment of `@talajs/dte-sv` documents only. Documents of other adapters issued before 0.8 got the environment their account had when migration `0013` ran. Check `fiscal_document.production` on those before you export or change the account to production: a production document recorded as test could let production numbers start again. Sequence keys can't start with `@test/`.

### Patch Changes

- Updated dependencies [b565aa2]
- Updated dependencies [71b718d]
  - @talajs/db@0.23.0
  - @talajs/contracts@0.23.0

## 0.22.0

### Minor Changes

- d5804ff: Much less CPU per request on Cloudflare Workers, so far fewer requests fail on the free plan's 10 ms limit.
  
  - `createDb()` now shares one Prisma client per isolate instead of building one for every request, which was most of each request's CPU. Each `TalaDb` still has its own connection, opened on its first query (a request that makes none opens nothing) and closed by `dispose()`. New: `db.run(fn)` makes that connection current, so transactions inside `fn` use it; Tala's request handlers, queue consumer, auth and MCP server already do. `createDb({ url, reuse: false })` restores a client per call. Needs `nodejs_compat`, which `@talajs/db` already needed.
  - The public shop menu is kept in memory for up to 15 seconds while the shop takes orders, and is built again as soon as the business changes something. It now sends an `ETag` and answers `If-None-Match` with `304`. A shop key that isn't shaped like one is turned away without a database lookup.
  - The register's Online button checks for orders every minute, rather than every 15 seconds, while its tab is hidden.
  - `@talajs/usdc` builds its chain client on first use, not for every request.
  
  No configuration changes and no migration.

### Patch Changes

- Updated dependencies [d5804ff]
  - @talajs/db@0.22.0
  - @talajs/contracts@0.22.0

## 0.21.0

### Minor Changes

- a4676b3: Make `<tala-shop>` fit any brand, and keep the shop open when a payment check fails for a moment.
  
  - **Theming:** every color, corner, border, shadow and font in the widget now comes from a `--tala-*` custom property, defaulting to the current look. New ones include `--tala-surface-2`, `--tala-muted`, `--tala-border`, `--tala-notice-bg`, `--tala-notice-text`, `--tala-danger`, `--tala-radius-pill`, `--tala-border-width`, `--tala-shadow` and `--tala-shadow-bag` (`none` works), `--tala-font-display`, `--tala-font-numeric` and `--tala-title-transform`. Main elements have `part` names, so a site can style them with `tala-shop::part(item-name)`. The full list is under "Theming" in the admin README.
  - **Logo:** shown whole, with clear space around it, on the accent color. Set a channel's `theme.logoShape` to `circle` (the admin's "The logo fills the circle") for a logo made to be cropped round.
  - **Prices:** `prices="plain"` shows menu prices without the currency (`15`, `3.50`). Totals, checkout and emails keep it.
  - **Layout:** the panel sizes to its content, up to `--tala-panel-max-height`. Items without a picture no longer show an empty grey box.
  - **Title:** the shop shows the channel's display name alone. Without one, it shows the business's name, plus the store's name when there's more than one store. The menu has it as `channel.title`.
  - **Checkout and order pages** take the same tokens and wear the order's channel colors. `serveCheckout({ styles })` adds your stylesheet. `ShopOrder` and `CheckoutView` have the channel's `theme`.
  - **Payment checks:** a payment module's status is cached for 60 seconds per business, and a check that fails or takes over 3 seconds keeps the module's last answer and logs the failure. Only a module saying it's not set up (or needs funds) closes online ordering. Paying checks again, and a module that's really down answers `error.payOptionGone`. Adapter authors: throw from `status` when you can't tell (see `docs/adapters.md`).
  - `Translator.plainMoney` formats an amount without its currency.

### Patch Changes

- 68f720b: A payment module that was fixed (for example, USDC's gas wallet funded) takes payments again at once. Only a module's "ready" answer is now cached for 60 seconds; any other answer is asked again on the next request. Payments at the register always ask the module again, as online payments do.
- Updated dependencies [a4676b3]
  - @talajs/contracts@0.21.0
  - @talajs/db@0.21.0

## 0.20.0

### Minor Changes

- c82d238: Online ordering in your customers' languages. Run `tala-db migrate` (migration `0026`).
  
  - **Language packs:** the `<tala-shop>` widget, the checkout and order status pages, the online order emails, the sign-in email and the shop API's texts all come from one catalog, `ShopMessages` in `@talajs/contracts/i18n`. English is built in. Add a language with a pack, `{ locale, messages }`; a partial pack falls back to English key by key, and `es-SV` falls back to `es`. Dates and money follow the language. A complete Spanish pack to start from is in `@talajs/admin`'s `src/shop/locales/es.ts`.
  - **The widget** uses its `lang` attribute, else `<html lang>`. Register packs before or after `shop.js` with `registerShopLocale(pack)` or `customElements.get('tala-shop').register(pack)`. Changing `lang` keeps the bag.
  - **The checkout and status pages** use the order's language, then `?lang=`, then the browser's. Pass the packs' script URLs to `serveCheckout({ locales })`.
  - **Orders and sign-ins store `locale`**, sent by the widget and returned on orders and the checkout view. Pass `locales` to `createTalaConsumer({ orders })` and `createTalaApp({ shopAccounts })` for the emails; a custom `render` gets `locale`.
  - **API errors** keep their English `message` and add `messageCode` and `messageValues`, so clients can translate them. The menu has `messageCode` when it isn't taking orders.

### Patch Changes

- Updated dependencies [c82d238]
  - @talajs/contracts@0.20.0
  - @talajs/db@0.20.0

## 0.19.0

### Minor Changes

- 4826eac: Tables, checks and hand-offs for bars and table service. Run `tala-db migrate` (migration `0025`).
  
  - **Tables and sections:** on the store page, add sections (the patio, the bar) and their tables, booths and bar seats. Click a square to place a table on a small grid, or leave it as a tile. The API is `/floor-sections`, `/floor-tables` and `GET /stores/{id}/floor`.
  - **The floor at the register:** once a store has a table, Tabs opens the floor. Each table shows its tabs, what's due, how long it's been open and who's serving it. Tap a free table to start a tab there. There's a Mine filter, and bar tabs are listed below the tables. Kitchen tickets and the orders list show the table.
  - **Move, merge, hand off:** from a tab, repeat the last round, move it to another table, move items to another check (or a new one for one guest), merge it into another tab, or give it to another server. At the end of a shift, "Hand off my tabs" gives them all at once. The API is `POST /orders/{id}/move-lines`, `/merge` and `/orders/hand-off`.
  - **Split evenly:** the pay screen splits what's left between any number of guests and counts down as each one pays.

### Patch Changes

- Updated dependencies [4826eac]
  - @talajs/contracts@0.19.0
  - @talajs/db@0.19.0

## 0.18.0

### Minor Changes

- 38d2155: Online ordering, release 2: partner channels, orders for another day, codes, points, tips and customer accounts. Run `tala-db migrate` (migration `0024`).
  
  - **Partner channels:** give a channel its own shop name, colors, logo and website. `<tala-shop>` uses them. Partners get a guide (`docs/shop-api.md`) and the shop API alone at `/v1/shop/openapi.json`. Sales by channel are on the Online channels page and in `GET /reports/sales?groupBy=channel`, and the orders list has a "Sold on" filter and column.
  - **Orders for another day:** each store can take orders up to 14 days ahead. They're paid within a day, show under Upcoming on the register, and reach the kitchen screen on their day.
  - **Codes, points and tips:** after placing an order, customers can add a promo code, spend their points (signed in) and leave a tip from the store's percentages, then pay.
  - **Customer accounts:** pass `shopAccounts: { mailer }` to `createTalaApp`. Customers sign in with a code by email, and see their points and past orders with "Order again".

### Patch Changes

- Updated dependencies [38d2155]
  - @talajs/contracts@0.18.0
  - @talajs/db@0.18.0

## 0.17.0

### Minor Changes

- 59fb712: Online ordering: sell some items on your website, paid online and picked up at the counter. Run `tala-db migrate` (migration `0023`).
  
  - **Channels** (Online channels in the admin) choose which items are sold online, each with a publishable key and an embed snippet.
  - **`<tala-shop>`**, a storefront widget served by `serveShop` from `@talajs/admin`: a shopping bag on your website with the menu, the cart, pickup as soon as possible or later today, and payment through any payment module with a checkout page (USDC on Base, Wompi).
  - **Paid before it's made:** orders wait for payment, then show up on the register (an Online button with a badge and a chime) and the kitchen screen. Staff mark them ready, picked up, or cancel and refund.
  - **Emails** with `orders: { mailer }` in `createTalaConsumer`: pay to confirm, a reminder after a failed payment, paid, ready and canceled.
  - **Store settings:** online orders on or off, pickup hours, preparation time and pickup slots.
  - Add `sweepOnlineOrders` to your Cron Trigger: it cancels orders nobody paid for in time and puts their stock back.

### Patch Changes

- Updated dependencies [59fb712]
  - @talajs/contracts@0.17.0
  - @talajs/db@0.17.0

## 0.16.0

### Minor Changes

- f903b67: Loyalty points. Customers earn points on what they spend and spend them at the register. The rules follow the Deloco protocol: points per unit spent, a redemption rate, a minimum order, a cap per order, faster earning for regulars, and referral points. Run `tala-db migrate` (migration `0022`).
  
  - Turn it on under Customers → Loyalty in the admin (owners). It's off until then.
  - At the register, the pay screen has **Add customer** (search, or add someone new) and **Use points**. The receipt shows the points earned.
  - Each customer's page shows their points, the history and who referred them. Managers can adjust a balance with a note.
  - API: `GET`/`PUT /loyalty`, `GET /customers/{id}/loyalty`, `POST /customers/{id}/loyalty/adjustments` and `POST /orders/{id}/loyalty`. `Customer` gains `loyaltyPoints` and `referredById`. `Order` gains `customer` and `loyalty`. Discounts can have the source `LOYALTY`. There's a new event, `loyalty.changed`.
  - Refunds take points back in proportion, so a balance can go below zero.

### Patch Changes

- Updated dependencies [f903b67]
  - @talajs/contracts@0.16.0
  - @talajs/db@0.16.0

## 0.15.1

### Patch Changes

- 40f750c: The customer's checkout page is now its own small page instead of a route inside the admin.
  
  - Payments have a `checkoutUrl`, the whole link to show as a QR code or send. `checkoutToken` stays.
  - `createTalaApp({ checkout: { url } })` sets where checkout links point: a path (default `/pay`) or a full URL.
  - `serveCheckout` from `@talajs/admin` serves the page at `/pay/<token>`, with no admin around it, `noindex`, no referrer and a strict Content Security Policy. Add it to your Worker: `app.get('/pay/*', (c) => checkout(c.req.raw, c.env))`, before the admin if the admin is mounted at `/`.
  - The admin no longer answers `/admin/pay/<token>`. QR codes shown before upgrading stop working, so finish or cancel open checkouts first.
- Updated dependencies [40f750c]
  - @talajs/contracts@0.15.1
  - @talajs/db@0.15.1

## 0.15.0

### Patch Changes

- @talajs/contracts@0.15.0
  - @talajs/db@0.15.0

## 0.14.0

### Minor Changes

- 113a705: Pictures for menu items. Run `tala-db migrate` (migration `0021`).
  
  - **Storage you choose.** Pass `images: { storage }` to `createTalaApp`, with an `ImageStorage`: an object store, optionally with resizing. Tala keeps one original per picture and makes each size the first time it's asked for. The example worker uses R2 and the Cloudflare Images binding, which is free at a café's scale. Without `images`, nothing changes: items have no pictures and uploads answer 501.
  - **API.**
    - `POST /items/{id}/images` uploads a picture: JPEG, PNG, WebP or AVIF, up to 10 MB, managers only. The type is read from the file itself, not the header.
    - `PATCH /items/{id}/images/{imageId}` changes the description or moves the picture. `DELETE` removes it.
    - `Item` has `images`, main one first, each with a public `url`.
    - `GET /v1/public/images/{tenantId}/{imageId}?w=` serves a picture without sign-in, for storefronts and chat clients. It picks AVIF or WebP for browsers that take them, and caches each size for a year.
  - **Contracts.** `IMAGE_WIDTHS`, `imageWidth()` and `imageSrc()` pick sizes. There are new error codes: `unsupported_image`, `too_large` and `not_configured`.
  - **Admin.** Item pages have a Pictures card: add, describe, make main, remove. Photos are shrunk in the browser before upload, which also removes the location data phones add. Register tiles show the main picture.
  - **MCP.** `createTalaMcp` takes the same `images`. `list_items` and `get_item` include picture links.

### Patch Changes

- Updated dependencies [113a705]
  - @talajs/db@0.14.0
  - @talajs/contracts@0.14.0

## 0.13.0

### Minor Changes

- 2566aff: The kitchen screen is now turned on per store. Run `tala-db migrate` (migration `0020`).
  
  - **Off by default,** for new stores and existing ones. A store that doesn't use a kitchen screen no longer piles up tickets that are hours old.
  - **Turning it on.** Managers turn it on under Stores, or from the Kitchen page. The screen starts with what's sold from then on, never a backlog. Turning it off and on again starts from scratch.
  - **API.**
    - `Store` has `kitchenSince`, the time the screen was turned on, or `null` while it's off.
    - `kitchenScreen: true | false` on store create and update turns it on or off.
    - `GET /kitchen/tickets` returns `enabled: false` and no tickets while it's off.
  - **Admin.** The Kitchen menu item only shows for stores that have the screen on.
- 2566aff: Charts on the Overview, for managers.
  
  - **The day at a glance.** Today's sales, orders, average order and tips, each compared with the same weekday last week up to the same time of day.
  - **Charts.**
    - Today's sales by hour, against a typical day: the average of the last four of that weekday.
    - Sales for each of the last 14 days.
    - Busy hours: average orders by weekday and hour over four weeks.
    - Best sellers over the last 7 days.
    - How people paid today.
  - **Tables too.** Each chart has a table view for exact numbers.
  - **API.** All of it comes from one request, `GET /reports/overview?storeId=`, which needs a manager or above. Days follow the store's time zone and day cut-off.

### Patch Changes

- Updated dependencies [2566aff]
- Updated dependencies [2566aff]
  - @talajs/db@0.13.0
  - @talajs/contracts@0.13.0

## 0.12.0

### Minor Changes

- abf9ae1: Automatic promotions that don't depend on payment, plus happy hours and better use counting.
  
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

### Patch Changes

- Updated dependencies [abf9ae1]
  - @talajs/contracts@0.12.0
  - @talajs/db@0.12.0

## 0.11.0

### Minor Changes

- 086e8da: Kitchen and bar screen. `GET /kitchen?storeId` lists recent orders with lines still to make, the longest waiting first. A tab's second round shows up as a new ticket with just the new lines. `POST /kitchen/prepared` marks lines made, or brings them back. The admin has a new **Kitchen** page (`g k`) that updates every few seconds. Tap a line when it's made, or tap Done for the whole ticket. Tickets turn amber after 8 minutes and red after 15. Each screen can show only some categories, so the bar and the kitchen each see their own.
  
  This release has a migration: run `tala-db migrate`.

### Patch Changes

- Updated dependencies [086e8da]
  - @talajs/db@0.11.0
  - @talajs/contracts@0.11.0

## 0.10.0

### Minor Changes

- 31a2c08: End-of-day close-out. `GET /reports/close-out?storeId&date` covers one store's business day: sales, payments by type, the cash the drawer should hold, discounts and voids by person, and tabs still open. `POST /reports/close-out` records the cash counted, and the difference shows as short or over. The record goes in the activity log. The admin has a new **Close out** page for managers (`g e`) with a day picker and a print button.
- c0a1e55: Kitchen and bar screen. `GET /kitchen?storeId` lists recent orders with lines still to make, the longest waiting first. A tab's second round shows up as a new ticket with just the new lines. `POST /kitchen/prepared` marks lines made, or brings them back. The admin has a new **Kitchen** page (`g k`) that updates every few seconds. Tap a line when it's made, or tap Done for the whole ticket. Tickets turn amber after 8 minutes and red after 15. Each screen can show only some categories, so the bar and the kitchen each see their own.
  
  This release has a migration: run `tala-db migrate`.
- 677a707: Low-stock warnings, and pinned items on the register. **Run `tala-db migrate`** (migration `0017`).
  
  - Inventory: give a stock item a "Reorder at" level. At or below it, it shows as running low (amber) here and on the Overview; "Needs restocking" lists what's out or low, and those come first. `StockLevel` gains `reorderAt`; `isLow()` is exported from `@talajs/contracts`.
  - Items: managers can pin items to the register's Popular row at their store; pinned items come before the best-sellers. `StoreItem` gains `pinned` (`PUT /stores/{id}/items/{itemId}` leaves it as it is when omitted).
- 119b93f: Change many prices at once, now or at a set time. **Run `tala-db migrate`** (migration `0018`), and add `sweepPriceChanges(db)` to your Worker's `scheduled` handler next to `sweepCheckouts` (scheduled changes apply when it runs).
  
  - Admin → Items → Change prices: a category or the whole menu, raised or lowered by a percentage or an amount, rounded to 0.05, 0.10, … Every new price is shown before saving, and any can be left out. Scheduled changes are listed on Items until they apply, and can be canceled.
  - New endpoints: `GET/POST /price-changes`, `DELETE /price-changes/{id}` (managers). Applied changes record the old prices and are audit-logged.
  - `adjustPrice()` in `@talajs/contracts` does the arithmetic.
- bcfd213: Anyone on the team can mark an item sold out, and back on sale, at their store. Prices still need a manager.
  
  - Register: press and hold an item (or right-click it) → Mark sold out. Sold-out items stay on screen, greyed out at the end; tap one to put it back on sale.
  - Admin → Items: the "On sale at <store>" switch now works for staff too.
  - New endpoint: `PUT /stores/{id}/items/{itemId}/availability` (`{ available }`, staff). It's audit-logged (`item.availability`), and Activity now also names promotion and discount changes.
  - `RegisterData` gains an optional `availability.set(itemId, available)`.

### Patch Changes

- Updated dependencies [31a2c08]
- Updated dependencies [c0a1e55]
- Updated dependencies [677a707]
- Updated dependencies [119b93f]
- Updated dependencies [bcfd213]
  - @talajs/contracts@0.10.0
  - @talajs/db@0.10.0

## 0.9.0

### Minor Changes

- 50e95c6: Manual discounts at the register. **Run `tala-db migrate`** (migration `0015`).
  
  - Register → Pay → Discount: take an amount or a percentage off the whole order or one line, with a reason. Staff can give up to the business's limit (10% by default) on their own; above it, a manager enters their PIN to approve. Manual discounts can be removed before payment.
  - Admin → Promotions → "Discounts at the register" (owners): the staff limit and the reasons staff pick from.
  - New endpoints: `POST /orders/{id}/discounts` (403 `approval_required` with `details.limitBps` over the limit; send `approvalPin`) and `DELETE /orders/{id}/discounts/{discountId}`. Both are audit-logged.
  - `order.discounts` entries gain `lineId` (null for the whole order), `kind`, `value` and `approvedBy`. Order-wide discounts are shared over the lines in proportion, so `line.discountMinor` and tax stay per line. `allocateDiscounts()` and `lineDiscountLabel()` are exported from `@talajs/contracts`.
  - `Tenant` gains `staffDiscountLimitBps` and `discountReasons`.
- 7db2e86: Promo codes, and more kinds of promotion. **Run `tala-db migrate`** (migration `0016`).
  
  - Admin → Promotions → New promotion → "With a promo code": a code (case doesn't matter), and optionally how many times it can be used. Uses count open and completed orders; voiding an order gives its use back.
  - Rewards can now be a percentage off (the whole order, an item, or a category) or an amount off the order, as well as a free item. Any promotion can require the order to include something ("2 croissants").
  - Register → Pay → Code: enter a code; if it doesn't apply, the register says why (minimum spend not reached, expired, used up, …). The X takes a code off again, with any free item it added.
  - New endpoint: `POST /orders/{id}/codes`. `DELETE /orders/{id}/discounts/{discountId}` also removes codes. `Promotion` gains `trigger`, `code` and `maxRedemptions`; `OrderDiscount` gains `code`. `planPromotions()` plans the new rewards and reports why a promotion was skipped.
- 6e6e9dc: Promotions, starting with rewards for paying a certain way: for example, a free espresso with any order paid in full with USDC. **Run `tala-db migrate`** (migration `0014`).
  
  - Admin → Promotions: choose the payment module, the free item, and optionally a minimum spend and dates. The register's checkout dialog shows the reward and the reduced balance before the QR code.
  - The reward applies when one payment covers the whole balance that way, and comes off if the payment is canceled, fails or expires. An item already in the cart becomes free (extras are still charged); otherwise it's added.
  - Discounts are recorded per order line (`order.discounts`, `line.discountMinor`) and tax is on the discounted amount. `priceOrder` takes a per-line `discountMinor`.
  - New endpoints: `/promotions` and `POST /orders/{id}/payment-preview`.
  - `@talajs/dte-sv`: line discounts as `montoDescu` (the price before the discount in `precioUni`), and in `totalDescu`; the PDF shows them.

### Patch Changes

- Updated dependencies [50e95c6]
- Updated dependencies [7db2e86]
- Updated dependencies [6e6e9dc]
  - @talajs/contracts@0.9.0
  - @talajs/db@0.9.0

## 0.8.1

### Patch Changes

- @talajs/contracts@0.8.1
  - @talajs/db@0.8.1

## 0.8.0

### Minor Changes

- ff2c89d: Credit and debit notes.
  
  - **`POST /fiscal-documents/{id}/adjust`** (managers): a credit note (part of a sale refunded, a price lowered) or a debit note (a price raised) on an accepted document, sent like any other document (retries, contingency, manual transmission). A **partial refund** now gets a credit note on its own where the document takes one; otherwise it still goes to the review queue.
  - Adapters declare `adjustmentKinds`, the invoice kinds they `adjust` (`adjustable`), and implement `adjust`. Documents report `adjustable`; notes never stand for the order on receipts or in the orders list.
  - **`@talajs/dte-sv`**: notas de crédito (05, schema fe-nc-v4) and débito (06, fe-nd-v4) on comprobantes de crédito fiscal, linked to the invoice, and listed in the F-07 annex 1.
  - **Admin**: "Credit or debit note" on an accepted tax-credit invoice.
- 817dcd8: Monthly F-07 sales books for El Salvador.
  
  - **`@talajs/dte-sv` exports** (`GET /fiscal/exports/{id}?month=YYYY-MM`), in the layout of Hacienda's *Manual de usuario para carga de archivo de los anexos de la declaración F-07* (v14): no header, `;`, CRLF, Windows-1252.
    - `ventas-contribuyentes` (annex 1): one line per tax-credit invoice, the buyer's NRC, control number and generation code without dashes, the stamp as series.
    - `ventas-consumidor-final` (annex 2): one line per day of invoices, with the first and last generation codes.
    - `documentos-anulados`: the month's invalidated documents (detail type `D`).
    Invalidated documents stay out of annexes 1 and 2. The Renta codes (columns R/S and U/V) come from new account settings (default 1, gravada; 3, actividades comerciales).
  - Fiscal exports receive the account and may return bytes (`FiscalExport.run(documents, month, account)`).
  - The admin downloads exports as files, keeping their encoding.
- 3a37d76: Tax documents: manual transmission and the authority's test stage.
  
  - **Manual transmission** (`PUT /fiscal` with `transmission: "manual"`): documents are built, numbered and signed as usual, then wait (new status `MANUAL`) for someone to send them to the authority by hand. Download one document's files (`GET /fiscal-documents/{id}/download`, a zip or one `file`) or everything waiting (`GET /fiscal-documents/download`, a folder per document), then record the answer (`POST /fiscal-documents/{id}/result`: the authority's response as JSON, a stamp, or a rejection with reasons, which goes to the review queue). Invalidations wait the same way; recording one accepted invalidates its document, and an accepted replacement invalidates the original. Switching back to automatic sends whatever is still waiting.
  - **Test-stage progress** on `GET /fiscal` (`testProgress`) while the account is in test: accepted documents per kind against what the authority requires (adapters' `testRequirements`).
  - **Simulated outage** (`POST /fiscal/outage`, test environment only): the authority is treated as down for some minutes, so documents go into contingency and are then reported and sent as in a real outage. `POST /fiscal/sweep` sends what's due now.
  - `GET /fiscal-documents?relatedId=` lists events about documents. Adapters implement `sign`, and may add `downloads`, `parseResponse` and `testRequirements`.
  - **`@talajs/dte-sv`**: the files to send by hand (the DTE JSON, signed with `firmaElectronica`, and the body for Hacienda's API), reading Hacienda's pasted answer, and the test minimums: 90 facturas, 75 comprobantes de crédito fiscal, 5 invalidations and 5 contingency events.
  - **Admin → Tax documents**: Sending (automatic or by hand), test-stage progress with "Ready to request production", outage controls, a "To send" list with Download and Record result. The order's document shows its history.
  - Run `tala-db migrate` for migration `0013` (add-only: a status value, two account columns, a document column).
- c765f24: Tax documents with emailed receipts.
  
  - **Emails can carry attachments** (`EmailMessage.attachments`; the Resend mailer sends them). Fiscal adapters may give files for a receipt (`attachments`); the queue consumer attaches them once the document is accepted or issued in contingency.
  - **`@talajs/dte-sv`** attaches the *representación gráfica* (a one-page PDF with the QR code, control number, generation code and stamp, built in the Worker) and the DTE as JSON, signed and stamped. `representation()` is exported for printing elsewhere.
  - The README documents business invoices at the register, notes, monthly reports and the test stage.

### Patch Changes

- Updated dependencies [ff2c89d]
- Updated dependencies [3a37d76]
  - @talajs/contracts@0.8.0
  - @talajs/db@0.8.0

## 0.7.0

### Minor Changes

- 785dca2: The orders list: filters, sorting, totals and CSV export.
  
  - **`GET /orders` filters** by business days (`from`, `to`, in each store's time zone and cut-off: a sale counts on the day it was completed), refunds (`refund=any|full|partial|none`), how it was paid (`method`, `paymentTypeId`, `provider`), who sold it (`staffProfileId`), customer, tax document (`fiscalStatus`, `fiscalKind`), total (`minTotal`, `maxTotal`) and a search (`q`: order number, tab, customer name or email, tax document number). It **sorts** by `opened`, `closed`, `number` or `total`, ascending or descending, and each row says who sold it, the customer, how it was paid and its tax document.
  - **`GET /orders/totals`**: count, subtotal, tax, total, tips, refunds and net for everything a filter matches, per currency.
  - **`GET /orders/export`** (managers): the filtered list as CSV, in each store's local time.
  - **Admin → Orders & tabs**: search, day presets (today, yesterday, this week, this month, last month, custom), a filters sheet, sortable columns you can hide (remembered per device), a totals row and Export CSV. The filter lives in the URL, so a view can be bookmarked or shared.
  - Orders keep their refunded total (`refundedMinor`). Run `tala-db migrate` for migration `0012` (add-only: a column, backfilled from refunds).

### Patch Changes

- 9fffe46: Order lists sorted by time, and adapters that share the app's API.
  
  - **Fix: "newest first" order lists were out of order** when registers made random (v4) ids, as the web register did. `GET /orders` and a customer's order history now sort by when each order was opened (the id breaks ties), and page with an opaque cursor (`nextCursor` is no longer an id). An order's lines, payments and refunds are listed in the order they happened.
  - **Order, line, payment and refund ids from clients must be UUIDv7** (time-ordered; `uuidv7()` in `@talajs/contracts`). Others are refused with 400. The register and admin now make v7 ids.
  - **`@talajs/usdc`, `@talajs/wompi` and `@talajs/dte-sv` peer-depend on `@talajs/api`** instead of bundling their own: install them next to it. Apps no longer need an override to make `@talajs/dte-sv` use their API.
  - Releases check that every published package is at the same version and that internal ranges include it.
  - Run `tala-db migrate` for migration `0011` (add-only: two indexes on `order`).
- Updated dependencies [9fffe46]
- Updated dependencies [785dca2]
  - @talajs/contracts@0.7.0
  - @talajs/db@0.7.0

## 0.6.0

### Minor Changes

- 00d556d: Tax documents (electronic invoices), and El Salvador's DTE.
  
  - **Fiscal adapters** (`fiscal` in `createTalaApp`, `createTalaConsumer` and the new `sweepFiscal`): every completed sale gets an official document from the business's tax authority. It's built in the sale's transaction with a number that never repeats, and sent in the background. Rejections go to the review queue and can be sent again (`/fiscal-documents/{id}/resend`); when the authority can't be reached, documents are issued in contingency and reported and sent once it answers; accepted ones can be reissued and invalidated, and a full refund invalidates its document.
  - **The business's account** at `/fiscal` (owners; secrets encrypted with `encryptionKey`, never returned) with a connection check and exports (`/fiscal/exports/{id}?month=`).
  - **Business invoices:** customers' tax details at `/tax-profiles`; `POST /orders/{id}/complete` takes `taxProfileId`.
  - **Settings for the adapter** on stores, registers and payment types (`fiscal`), checked by it.
  - **Orders** carry their current document (`fiscal`) and `taxProfileId`; emailed receipts show it with a link to the authority's lookup. New review kind `FISCAL`, error codes `fiscal_error` and `fiscal_unavailable`.
  - **`@talajs/dte-sv`** (new): El Salvador's Ministerio de Hacienda. Consumer invoices (01) and tax-credit invoices (03), invalidation and contingency events, signed in the Worker with the business's certificate (RS512), Hacienda's retry policy, and a `mock` mode.
  - Run `tala-db migrate` for migration `0010`.
- 4c2c43a: Payment types: the cashier picks how the customer pays, and reports tell them apart.
  
  - **Payment types** (`/payment-types`): each business lists the ways it takes money outside Tala, such as its own card terminal or a bank transfer. Every business starts with **Card**. A type can require a reference (an approval code, a transfer number). Owners manage them under Payments.
  - **At the register**, after Cash, each type is a button; the payment is recorded as an external payment of that type (`paymentTypeId` on `POST /orders/{id}/payments`).
  - **Every payment has a `label`**: "Cash", the type's name, or the payment module's label (Wompi, USDC). The order page, receipts, the MCP `get_order` tool and the **sales by payment method** report use it; the report has one line per type, module and cash (keys `CASH`, `type:<id>`, `provider:<id>`).
  - A new payment method, `OTHER`, for types that aren't cards.
  - Run `tala-db migrate` for migration `0008`: it creates "Card" for every business and files past card-terminal payments under it. Card payments recorded without a type (`external: true`) are filed under the business's matching type.
- 618f2d7: Prices that include tax, shown that way everywhere.
  
  - **Orders remember their store's tax setting** (`pricesIncludeTax` on orders): changing a store's "prices include tax" setting no longer reprices orders that are already open. Run `tala-db migrate` for migration `0009`; existing orders take their store's current setting.
  - **The register, receipts and receipt emails** show the total and "Includes tax" when prices include tax, instead of a subtotal plus tax. The admin's order page labels the figures "before tax" and "included".
  - **`priceOrder` shares the tax over the lines** (`PricedLine.taxMinor`), proportionally and rounded so the lines add up exactly to the order's tax, for documents that list tax per line. It also returns `pricesIncludeTax`.

### Patch Changes

- Updated dependencies [00d556d]
- Updated dependencies [4c2c43a]
- Updated dependencies [618f2d7]
  - @talajs/contracts@0.6.0
  - @talajs/db@0.6.0

## 0.5.0

### Minor Changes

- 18dc85a: A register for touch screens, and card payments taken on your own card terminal.
  
  - **Admin Register**, rebuilt for phones up to landscape tablets:
    - the total and Charge are always in view (a bar at the bottom on phones and portrait tablets, a column on landscape tablets), and the item grid scrolls on its own;
    - items are added only on a deliberate tap: a scroll or a long press that starts on a tile never adds, and each add can be undone;
    - the item sheet is sized for fingers: 48px options with prices on their own side, big buttons for short pick-one groups, and required groups must be chosen before Add;
    - category chips in one row, search as you type, and a row of the most sold items;
    - tabs, split tender (cash with change, card, USDC) and an on-screen receipt;
    - **counter mode**: full screen without the admin's menus, remembered per device, keeping the screen on where the browser allows it. The Register opens with the sidebar collapsed.
  - **External card payments:** `POST /orders/{id}/payments` with `external: true` (and an optional `reference`, such as the approval code) records a card payment taken on a terminal that isn't connected to Tala. It's stored with provider `external`; refunds of it are recorded the same way. Run `tala-db migrate` for migration `0007`.
- 133a8cd: Wompi (El Salvador), and payment modules whose payment page the provider hosts.
  
  - **`@talajs/wompi`** (new): card payments on a Wompi payment link. The register shows a QR code; the customer pays by card on Wompi's page; Tala settles it from Wompi's signed webhook or by asking Wompi while the register waits. Each business connects its own App ID and API Secret under Payments (stored encrypted). Unpaid links are deactivated at expiry or cancel; a payment that arrives after a cancel goes to the review queue. A mock mode tries it without a Wompi account.
  - **Payment adapters** can now host the payment page themselves: `checkout.start` may return the provider's id, `checkout.check` asks the provider, `checkout.cancel` closes it there, `webhook` receives notifications at `POST /v1/webhooks/{provider}`, and `submit` and `refund` are optional (without `refund`, refunds are made at the provider and recorded in Tala). `ChargeRequest` gains `description`, `ChargeResult` gains `reference`.
  - **Registers** poll `POST /orders/{id}/payments/{paymentId}/check`; managers can `confirm-by-hand` a payment whose confirmation never arrived, recorded as an external payment and logged (`payment.confirmed_by_hand`).
  - **`sweepCheckouts(db, { payments, encryptionKey })`**: pass the adapters so providers are asked before a checkout expires, and their pages are closed.
  - **Payment modules** report `checkoutHint` and `refundsAtProvider`; the register's QR dialog and the refund dialog use them.

### Patch Changes

- Updated dependencies [18dc85a]
- Updated dependencies [133a8cd]
  - @talajs/contracts@0.5.0
  - @talajs/db@0.5.0

## 0.4.0

### Minor Changes

- 1d4798f: Staff profiles and a time clock.
  
  - **Staff profiles:** people who work shifts, at one or more stores, with an optional link to a team member, a register PIN (unique per business) and, for owners, pay rates with history.
  - **Time clock:** clock in and out, and breaks, at the admin's register (`POST /clock`) and at paired registers through sync (`clock.event`), offline included; retries never double. Shifts belong to the store's business day (new store setting `dayCutoffMinutes`, 04:00 by default) and are flagged when something looks wrong.
  - **Timecards:** by pay period (weekly, biweekly or semi-monthly). Managers fix punches as new correction events (originals stay, audited), approve per person or everyone, and reopen with a reason. Approved hours export as CSV, with pay columns for owners (and managers if allowed). New events: `shift.started`, `shift.ended`, `timecard.corrected`, `timecard.approved`, `timecard.reopened`.
  - **Sales attribution:** orders carry an optional `staffProfileId`, from the person clocked in on the register.
  - **MCP:** `who_is_working`, `list_shifts`, `hours_summary` and `propose_timecard_correction`.
  - **Admin:** Staff, Timecards, My hours, and Clock in/out on the register.
  
  **Breaking changes** (run `tala-db migrate` for migration `0006`):
  - Register PINs moved from memberships to staff profiles. The migration creates a linked profile for each member who had a PIN, but **those PINs must be set again** (the digest's salt changed).
  - `PUT/DELETE /memberships/{id}/pin` are removed; use `PUT/DELETE /staff/{id}/pin`.
  - Sync: the `staff` entity's `id` is now the staff profile id, and `/sync/pin` returns it. Mutations should send `actorStaffId`; `actorMembershipId` is still accepted for one release.

### Patch Changes

- Updated dependencies [1d4798f]
  - @talajs/contracts@0.4.0
  - @talajs/db@0.4.0

## 0.3.0

### Minor Changes

- f10f4aa: Payments beyond cash: customer-completed payments, payment modules, and USDC on Base.
  
  - `@talajs/api`:
    - Payment adapters can now offer customer-completed checkouts (a QR code at the register, a link online), as well as the existing synchronous `charge`. The payment waits as `PENDING` with a checkout token and an expiry. The public `/v1/checkout/{token}` shows and completes it, and it settles exactly once.
    - Expired or canceled checkouts free the balance; `sweepCheckouts` handles crons.
    - Payment modules per business: `/payment-modules` with status (not set up, ready, needs funds, off), setup, actions and turning off. Secrets are encrypted with the new `encryptionKey` option.
    - Refunds carry a `failureReason`.
    - **Breaking (adapter authors):** `charge` and `refund` now receive the business's account as a second argument; `charge` is optional.
  - New `@talajs/usdc`: `usdcOnBase()`. Customers sign an EIP-3009 authorization and pay no gas; the business's operator wallet relays it. Refunds come from a USDC float, and fail with the shortfall when it's short. Withdraw sends the float back to the business's wallet.
  - `@talajs/admin`:
    - a Payments page;
    - "How is the customer paying?" and a QR checkout at the register and on orders;
    - the customer's `/pay/:token` page;
    - refund failure messages.
  - `@talajs/db`: migration `0005_payments`. Run `tala-db migrate`.

### Patch Changes

- Updated dependencies [f10f4aa]
  - @talajs/contracts@0.3.0
  - @talajs/db@0.3.0

## 0.2.2

### Patch Changes

- e15184c: Owners can see and disconnect every app connected to their business.
  
  - `@talajs/api`: `GET /v1/tenants/{id}/connections` and `DELETE /v1/tenants/{id}/connections/{id}` (owners only). They list who connected each app (Claude and other MCP clients), its scopes and when it was last used, and disconnect one at once, without removing the person from the team.
  - `@talajs/auth`: connecting and disconnecting an app are recorded in the business's audit log (`connection.created`, `connection.revoked`).
  - `@talajs/admin`: Connected apps on the Team page for owners; connection entries in Activity.
- Updated dependencies [e15184c]
  - @talajs/contracts@0.2.2
  - @talajs/db@0.2.2

## 0.2.1

### Patch Changes

- fb95937: Connect Claude (and other MCP clients) to a business, read-only for now.
  
  - New `@talajs/mcp`: `createTalaMcp` serves a stateless remote MCP server (Streamable HTTP, protocol 2025-11-25) with read tools: business overview, categories, items, modifier groups, stock levels, sales summary, modifier usage and orders. Tools run as the person through the REST API, so they can never reach more than the person can in the admin. `talaWellKnown` serves the OAuth discovery documents from the origin root. Tool definitions are also exported from `@talajs/mcp/tools`, independent of MCP.
  - `@talajs/auth`: `createTalaAuth({ oauth })` turns the deployment into an OAuth 2.1 authorization server for MCP clients, using `@better-auth/oauth-provider` 1.7.27 (no Better Auth upgrade): dynamic client registration, PKCE, opaque 15-minute access tokens bound to the MCP URL and to one business, and 30-day rotating refresh tokens. Also `resolveAccessToken` and `cleanupOAuthClients`. Each grant is for exactly one business, chosen while connecting.
  - `@talajs/api`: `?q=` name search on items, stock levels, modifier groups and categories; `GET /reports/sales` and `GET /reports/modifier-usage`; identities can be bound to one tenant and to read-only scopes.
  - `@talajs/admin`: the sign-in, business choice and consent screens for connecting an app, and Connected apps (with Disconnect) on the account page.
  - Migration `0003_mcp`: run `tala-db migrate`.
- 457c756: Assistants can propose changes, applied only once a person confirms.
  
  - `@talajs/mcp`: write tools `propose_stock_adjustment` (staff), `propose_item_change`, `propose_modifier_group_change` and `propose_category_change` (managers), plus `get_proposal`, `apply_proposal` and `discard_proposal`. Each proposal is one change with a before/after diff. Applying checks the person, the 15-minute expiry, their current role, and that the target hasn't changed since. It's idempotent.
  - `@talajs/api`: `/v1/tenants/{id}/proposals` (create, list, get, approve, apply, discard), with every step in the audit log. Tenants gain `writeApproval` (`CHAT` or `ADMIN`): with `ADMIN`, a proposal applies only after its author approves it in the admin, which a connected app can never do. Managers can now read the audit log.
  - `@talajs/admin`: Assistant changes (your proposals, the approve page, and the owner's approval setting) and Activity (the audit log, for managers and owners).
  - `@talajs/db`: migration `0004_proposals`: run `tala-db migrate`. `tala-db migrate` now warns when the database's sessions aren't in UTC. Prisma's Postgres adapters store timestamps shifted by the offset otherwise; see the `@talajs/db` README.
- Updated dependencies [fb95937]
- Updated dependencies [457c756]
  - @talajs/contracts@0.2.1
  - @talajs/db@0.2.1

## 0.2.0

### Minor Changes

- ae21e81: Built-in sign-in for merchants and staff, invitations, and register PINs.
  
  - New `@talajs/auth`: optional first-party sign-in powered by Better Auth. Magic link by default (works on Workers Free), email and password opt-in (needs Workers Paid for hashing), Google wired but off. One new secret: `BETTER_AUTH_SECRET`.
  - Invitations by email (`/v1/tenants/{id}/invitations`, `/v1/invitations/accept`) for any identity source with a verified email. Sign-up is invite-only unless `allowSelfServeTenants` is set.
  - Staff PINs for registers: set in the admin, checked online with a per-register lockout (`/sync/pin`), and a `staff` sync entity plus `actorMembershipId` on mutations for offline attribution.
  - A tenant audit log for invitations, memberships, PINs and settings.
  - `Identity` gains `email`, `emailVerified` and `name`; memberships gain `email`, `displayName` and `hasPin`; `/v1/me` gains `email`, `name`, `canCreateTenant` and per-membership `membershipId` and `hasPin`.
  - Managers can now list members and invite staff to their own stores; changing members stays owner-only.
  - Migration `0002_better_auth`: run `tala-db migrate`.
  - Admin: a `better-auth` auth mode with sign-in, invitation, password reset and account screens, invitations on the Team page, and a business switcher.

### Patch Changes

- Updated dependencies [ae21e81]
  - @talajs/contracts@0.2.0
  - @talajs/db@0.2.0

## 0.1.1

### Patch Changes

- e5f4fb8: Published `package.json` files no longer declare the development-only `@talajs/source` export condition, which pointed at TypeScript sources that aren't included in the packages.
- Updated dependencies [e5f4fb8]
  - @talajs/contracts@0.1.1
  - @talajs/db@0.1.1

## 0.1.0

### Minor Changes

- 5ab3a14: First public release. `@talajs/api` is a mountable Hono API for Cloudflare Workers covering tenancy, catalog, inventory, customers, orders and tabs, cash payments and refunds, a domain-event queue with Resend receipts, and offline register sync with a review queue. `@talajs/db` ships the Postgres schema, migrations and the `tala-db` CLI; `@talajs/contracts` the shared Zod schemas, pricing and ids; `@talajs/admin` the React admin and `serveAdmin()`.

### Patch Changes

- Updated dependencies [5ab3a14]
  - @talajs/contracts@0.1.0
  - @talajs/db@0.1.0
