---
"@talajs/admin": minor
"@talajs/api": minor
"@talajs/contracts": minor
---

Make `<tala-shop>` fit any brand, and keep the shop open when a payment check fails for a moment.

- **Theming:** every color, corner, border, shadow and font in the widget now comes from a `--tala-*` custom property, defaulting to the current look. New ones include `--tala-surface-2`, `--tala-muted`, `--tala-border`, `--tala-notice-bg`, `--tala-notice-text`, `--tala-danger`, `--tala-radius-pill`, `--tala-border-width`, `--tala-shadow` and `--tala-shadow-bag` (`none` works), `--tala-font-display`, `--tala-font-numeric` and `--tala-title-transform`. Main elements have `part` names, so a site can style them with `tala-shop::part(item-name)`. The full list is under "Theming" in the admin README.
- **Logo:** shown whole, with clear space around it, on the accent color. Set a channel's `theme.logoShape` to `circle` (the admin's "The logo fills the circle") for a logo made to be cropped round.
- **Prices:** `prices="plain"` shows menu prices without the currency (`15`, `3.50`). Totals, checkout and emails keep it.
- **Layout:** the panel sizes to its content, up to `--tala-panel-max-height`. Items without a picture no longer show an empty grey box.
- **Title:** the shop shows the channel's display name alone. Without one, it shows the business's name, plus the store's name when there's more than one store. The menu has it as `channel.title`.
- **Checkout and order pages** take the same tokens and wear the order's channel colors. `serveCheckout({ styles })` adds your stylesheet. `ShopOrder` and `CheckoutView` have the channel's `theme`.
- **Payment checks:** a payment module's status is cached for 60 seconds per business, and a check that fails or takes over 3 seconds keeps the module's last answer and logs the failure. Only a module saying it's not set up (or needs funds) closes online ordering. Paying checks again, and a module that's really down answers `error.payOptionGone`. Adapter authors: throw from `status` when you can't tell (see `docs/adapters.md`).
- `Translator.plainMoney` formats an amount without its currency.
