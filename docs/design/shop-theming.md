# Theming the shop, and payment checks that don't close it

Status: **built** (2026-12-20), on `feat/shop-theming`.

A café with a strict design system embedded `<tala-shop>`: square corners, hairlines instead of
shadows, lowercase display headings, prices without a currency symbol, warm notices. It set every
documented property (`--tala-accent`, `--tala-accent-text`, `--tala-surface`, `--tala-text`,
`--tala-font`, `--tala-radius`) and the widget still looked like another product: most corners,
colors and shadows were hard-coded, the logo was cropped, there was one font for everything, the
title read like a breadcrumb, and empty grey squares stood in for missing pictures.

Separately, the shop said "Online payment isn't set up yet" on about one menu request in three,
for a USDC module that was set up and ready: its status check asks a public RPC, which sometimes
fails, and a failed check counted as "not set up".

## 1. Design tokens

Every color, radius, border, shadow and font in the widget's stylesheet
(`packages/admin/src/shop/styles.css`) comes from a `--tala-*` custom property, with today's look
as the default. The defaults are written once, in the `.tala-shop` block; a test
(`styles.test.ts`) fails on any hex or functional color, `px` radius or border, fixed shadow or
font family outside it.

- Colors: `accent`, `accent-text`, `surface`, `surface-2`, `text`, `muted`, `border`, `notice-bg`,
  `notice-text`, `danger`, `danger-text`, `badge`. `muted` and `border` default to mixes of text into
  surface, so a dark theme that sets only `surface` and `text` still gets readable hairlines.
- Shape: `radius` (the panel; inner corners scale from it, so one property squares everything),
  `radius-pill` (bag, badge, chips, icon buttons), `border-width`.
- Depth: `shadow`, `shadow-bag`. The panel now always has a border (`--tala-border`, light by
  default), so `none` leaves a visible edge.
- Type: `font`, `font-display` (title, headings), `font-numeric` (prices, totals, quantities),
  `title-transform`, `title-weight`, `title-tracking`, `name-weight`.
- Layout: `panel-max-height`, `logo-inset`, `logo-bg`, `logo-border`.

The list, defaults and what each styles are in the admin README ("Theming"), which also says
they're a stable API: renamed or removed only in a major release.

The order stays: the page's `--tala-*`, then the channel's colors (`--tala-channel-*`, from the
admin), then the defaults.

## 2. Parts

What properties can't reach, `::part()` can: `bag`, `bag-logo`, `panel`, `header`, `title`,
`close`, `notice`, `category`, `item`, `item-image`, `item-name`, `item-description`, `price`,
`button`, `button-primary` (with `button`), `input`. Also a stable API.

## 3. The logo, prices, layout, title

- **Logo:** shown whole (`object-fit: contain`), inset by `--tala-logo-inset` (18%) on the accent.
  `theme.logoShape: 'circle'` fills the round bag for logos made to be cropped. It's in the stored
  theme JSON, so no migration.
- **Prices:** `prices="plain"` on the element shows menu prices as a printed menu does (`15`,
  `3.50`: whole amounts drop their decimals), through `Translator.plainMoney`. Totals, checkout and
  emails keep the currency. `tabular-nums` goes on the number alone (`<span class="num">`), never
  on a phrase such as "from $4.50", since some fonts widen spaces under it.
- **Layout:** the panel grows with its content up to `--tala-panel-max-height` (and the window)
  instead of a fixed 640px. Items without a picture have no picture box unless some items in the
  list have one, so rows stay aligned.
- **Title:** the API computes `ShopMenu.channel.title`: the display name alone; otherwise the
  business's name, plus the store's name when the business has more than one active store. The
  admin explains the rule under the Shop name field.

## 4. The checkout and order pages

They're React and shadcn, not the widget, so `src/checkout/theme.css` maps the same `--tala-*`
properties onto shadcn's variables (`--primary`, `--card`, `--border`, `--radius`...) inside
`.tala-checkout`, falling back to the admin's look (captured on `:root` as `--ui-*`, so dark mode
still works). The pages also wear the order's channel colors: `CheckoutView.theme` and
`ShopOrder.theme` carry them, and the page sets `--tala-channel-*` on the document.

A site's own tokens reach the pages through `serveCheckout({ styles })`: stylesheet URLs (paths on
the host, or https), linked in the page and allowed in its `style-src`.

## 5. Payment checks that don't close the shop

`moduleOf` (`packages/api/src/domain/payment-modules.ts`) remembers each module's last `status`
answer per tenant, in the isolate's memory:

- A `READY` answer is trusted for 60 seconds (`STATUS_TTL_MS`). Any other answer is asked again
  on the next request, so the shop reopens as soon as the business fixes the module (0.20.1: a
  cached "needs funds" kept refusing payments for a minute after the gas wallet was funded).
- A check that throws or doesn't answer in 3 seconds keeps the last answer and logs
  `payment module "<id>" status check failed for tenant <id>, using its last known state: <reason>`.
- With no earlier answer, the menu assumes the module is fine (`assumeReady`): only a definite
  `NOT_SET_UP` or `NEEDS_FUNDS` closes online ordering. The admin's payment modules page still
  says "Could not check the module right now".
- Paying (`POST /v1/shop/orders/{token}/pay`) asks again (`fresh`), still falling back to the last
  answer on a failure. A module that's really down fails there with `error.payOptionGone`, so
  nothing is sold that can't be paid. Setup and module actions ask again too.

Memory per isolate is enough: the cost of a cold isolate is one check, and nothing outlives a
request but the map. The timeout's timer is cleared when the check settles.

## 6. Tests

- API (`shop-theming.test.ts`): a check that throws or hangs after succeeding keeps the menu open
  and is logged; "not set up" closes it and refuses orders; a "ready" answer is trusted for a minute, a "not set up" is asked again at once,
  then asked again; paying asks again and fails with `error.payOptionGone`; the title rule; the
  logo shape is validated.
- Widget (Chromium): parts, plain prices with the number alone in tabular figures, picture boxes,
  the logo's shapes, a page's tokens (square, shadowless, its own notice and border colors, a
  lowercase title), the panel sizing to its content. Checkout pages wear the channel's colors.
- Visual regression (`visual.test.tsx`, Vitest's `toMatchScreenshot`): the bag, the menu, an item
  sheet, the notice and the status in the default theme and a custom one (dark, square,
  shadowless, a serif display face, plain prices, a logo), and the checkout and order pages in
  both. References are renders from CI's own runner, made by the manual Visual references
  workflow (an artifact to review and commit); on other systems they're skipped.
