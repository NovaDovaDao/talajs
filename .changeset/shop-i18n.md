---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Online ordering in your customers' languages. Run `tala-db migrate` (migration `0026`).

- **Language packs:** the `<tala-shop>` widget, the checkout and order status pages, the online order emails, the sign-in email and the shop API's texts all come from one catalog, `ShopMessages` in `@talajs/contracts/i18n`. English is built in. Add a language with a pack, `{ locale, messages }`; a partial pack falls back to English key by key, and `es-SV` falls back to `es`. Dates and money follow the language. A complete Spanish pack to start from is in `@talajs/admin`'s `src/shop/locales/es.ts`.
- **The widget** uses its `lang` attribute, else `<html lang>`. Register packs before or after `shop.js` with `registerShopLocale(pack)` or `customElements.get('tala-shop').register(pack)`. Changing `lang` keeps the bag.
- **The checkout and status pages** use the order's language, then `?lang=`, then the browser's. Pass the packs' script URLs to `serveCheckout({ locales })`.
- **Orders and sign-ins store `locale`**, sent by the widget and returned on orders and the checkout view. Pass `locales` to `createTalaConsumer({ orders })` and `createTalaApp({ shopAccounts })` for the emails; a custom `render` gets `locale`.
- **API errors** keep their English `message` and add `messageCode` and `messageValues`, so clients can translate them. The menu has `messageCode` when it isn't taking orders.
