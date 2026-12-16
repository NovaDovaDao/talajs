---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/admin": minor
---

Online ordering: sell some items on your website, paid online and picked up at the counter. Run `tala-db migrate` (migration `0023`).

- **Channels** (Online channels in the admin) choose which items are sold online, each with a publishable key and an embed snippet.
- **`<tala-shop>`**, a storefront widget served by `serveShop` from `@talajs/admin`: a shopping bag on your website with the menu, the cart, pickup as soon as possible or later today, and payment through any payment module with a checkout page (USDC on Base, Wompi).
- **Paid before it's made:** orders wait for payment, then show up on the register (an Online button with a badge and a chime) and the kitchen screen. Staff mark them ready, picked up, or cancel and refund.
- **Emails** with `orders: { mailer }` in `createTalaConsumer`: pay to confirm, a reminder after a failed payment, paid, ready and canceled.
- **Store settings:** online orders on or off, pickup hours, preparation time and pickup slots.
- Add `sweepOnlineOrders` to your Cron Trigger: it cancels orders nobody paid for in time and puts their stock back.
