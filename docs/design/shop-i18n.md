# Languages for online ordering

Status: **built** (2026-12-19), on `feat/shop-i18n`.

A café in San Salvador sells to customers who read Spanish; one in Montréal, French and English.
Everything a customer sees when ordering online was English-only. Now it can be in any language:
the `<tala-shop>` widget, the checkout page (`/pay/<token>`), the order status page
(`/pay/order/<token>`), the online order emails (placed, reminder, paid, ready, canceled), the
sign-in email, and the texts and errors the shop API returns. Dates and money follow the language.

English is built in and is the fallback. **Tala ships no other language**: a language is a
*pack* the business adds, so Tala doesn't carry translations it can't check.

Not here: the admin and the register (staff screens), and **menu translations** (see §7).

## 1. The catalog

Every customer-facing string is a key in one typed catalog, `ShopMessages`, in
`@talajs/contracts/i18n` (`packages/contracts/src/i18n/en.ts`). The module has no dependencies (no
zod), so the widget and checkout page import it without growing.

- A message is a string, or a function of named values: `'status.number': ({ number }) => ...`.
- Functions also get formatters for the active locale: `plural(n, { one, other, ... })` follows
  `Intl.PluralRules` (never `n === 1`), and `list(items, 'disjunction')` makes "a, b or c".
- Keys are grouped by surface: `bag.*`, `menu.*`, `item.*`, `cart.*`, `details.*`, `status.*`,
  `extras.*`, `signIn.*`, `account.*`, `checkout.*`, `orderPage.*`, `email.*`, `closed.*`,
  `error.*`.

`createTranslator(requested, { packs, onMissing })` returns a `Translator`: `t(key, values)`,
`code(key, values)` for keys that came from the API, `plural`, `list`, and `money`, `time`,
`when`, `day` and `date`, which use `Intl` in the active locale and the **store's time zone**.

## 2. Packs and fallback

A pack is `{ locale, messages }`. `messages` may be partial.

- **Which pack:** the requested tag, then each shorter tag (`es-SV`, then `es`), then English.
  The translator's `locale` is the first of those with a pack, and dates and money use it.
- **Key by key:** a key missing from `es-SV` comes from `es`, then from English. A raw key is
  never shown. `onMissing(locale, key)` fires once per key that falls back to English; the widget
  and checkout page log a warning there in development builds only.
- **Layering:** an `es-SV` pack only needs what differs from `es`. Two packs for the same locale
  merge, the later one winning.
- **Type-checking a pack:** `satisfies ShopMessages` checks that every key is there with the right
  values; `Partial<ShopMessages>` checks a pack that overrides only some. In plain JavaScript, a
  JSDoc `/** @type {import('@talajs/contracts/i18n').ShopLocalePack} */` does the same in editors.
  A complete Spanish pack is `packages/admin/src/shop/locales/es.ts`; it isn't bundled.

## 3. In the browser

Packs register into a queue on the page, `globalThis.talaShopLocales`, and a `tala-shop-locale`
event says one arrived. So the order scripts load in doesn't matter: a pack can come before or
after `shop.js`, and the widget re-renders when it arrives.

```js
// Any of these, before or after shop.js:
customElements.get('tala-shop')?.register(pack)        // once shop.js has loaded
import { registerShopLocale } from '@talajs/contracts/i18n'; registerShopLocale(pack)
;(globalThis.talaShopLocales ??= []).push(pack); dispatchEvent(new Event('tala-shop-locale'))
```

**The widget's language** is its `lang` attribute, else the page's `<html lang>`, matched to the
closest registered pack, else English. Not the browser's language: the page is already in the
language the site chose, and a widget in another language would look broken. Changing `lang` (or
`<html lang>`) re-renders in place, so the bag, the open screen and the form stay.

**The checkout and status pages** are Tala's own pages, so they choose: the order's locale, then
`?lang=`, then `navigator.languages`, then English. (`navigator.languages` stands in for
`Accept-Language`; it's what the browser sends.) `serveCheckout({ locales })` takes the packs as
script URLs, loads them before the page and adds their origins to `script-src`; non-https URLs on
another host are refused.

## 4. On the server

- **`locale` on the order and on the sign-in request.** The widget sends its language with
  `POST /v1/shop/orders` and `POST /v1/shop/sign-in`. It's validated as a BCP 47 tag (at most 35
  characters) and stored canonical (`es-sv` becomes `es-SV`). Migration `0026` adds the nullable
  columns with a length check; nothing else changes. Orders expose it (`ShopOrder.locale`,
  `Order.locale`), and so does the checkout view (`CheckoutView.locale`), for the pages.
- **Emails** follow the stored locale: `createTalaConsumer({ orders: { mailer, locales } })` and
  `createTalaApp({ shopAccounts: { mailer, locales } })` take the packs. Custom `render`
  functions get `locale` in their data. With no packs, emails are English as before.
- **API texts and errors** keep their English `message` and stable `code`, and add `messageCode`
  (a catalog key) with `messageValues`. The menu's closed reason has `messageCode` too. The
  widget and pages show `messageCode` translated, else the English message. The server never
  translates: it doesn't know the reader's language for every request, and the client already
  has the packs.

## 5. Decisions

1. **Plugins, not bundled languages.** Translations Tala can't proofread would be worse than
   English. A business adds the languages it serves; a community `@talajs/shop-locales` package
   can come later without changes here (it would only export packs).
2. **One catalog for widget, pages and emails,** so a pack translates all of them at once and
   "Ready for pickup" reads the same everywhere.
3. **Functions, not ICU strings.** Messages are TypeScript, so values are type-checked and plural
   rules come from `Intl`; no message-format parser ships to phones.
4. **The page's language for the widget,** the order's for everything after: emails and status
   pages use what the customer ordered in, even on another device.
5. **The stored locale is what was asked for** (`es-SV`), not the pack that matched, so a server
   with a closer pack than the widget had can use it.

## 6. Tests

- `packages/contracts/src/i18n/index.test.ts`: fallback chain, partial packs, plurals, money and
  dates, codes, the registry.
- `packages/api/test/shop-i18n.test.ts`: `locale` stored, canonical and validated; on the order,
  the orders list and the checkout view; each email in the order's language with English for the
  rest, `es-SV` to `es` to English; the sign-in email; `messageCode` on closed menus, refused
  pickup times and promo codes.
- `packages/admin/src/shop/shop.test.tsx` (Chromium): English with no packs; a full pack switches
  every screen, dates, money and plurals included, with no English left; a partial pack; `es-SV`,
  `es-MX`, an unknown language; `<html lang>`; a pack registered after `shop.js`; changing `lang`
  keeps the bag; error codes translated.
- `packages/admin/src/checkout/pages.test.tsx` (Chromium): the checkout and status pages follow
  the order's locale; `serve/index.test.ts`: `serveCheckout({ locales })`.

## 7. Later: menu translations

Item, category and modifier names and descriptions are the business's own text and stay in one
language here. Translating them needs per-locale columns (or a `translations` JSON per row), an
editor in the admin, and the menu endpoint choosing by `?locale=`. It's a separate design: it
touches the catalog tables and the admin, and nothing in this one blocks it.
