---
"@talajs/contracts": patch
"@talajs/api": patch
"@talajs/admin": patch
---

The customer's checkout page is now its own small page instead of a route inside the admin.

- Payments have a `checkoutUrl`, the whole link to show as a QR code or send. `checkoutToken` stays.
- `createTalaApp({ checkout: { url } })` sets where checkout links point: a path (default `/pay`) or a full URL.
- `serveCheckout` from `@talajs/admin` serves the page at `/pay/<token>`, with no admin around it, `noindex`, no referrer and a strict Content Security Policy. Add it to your Worker: `app.get('/pay/*', (c) => checkout(c.req.raw, c.env))`, before the admin if the admin is mounted at `/`.
- The admin no longer answers `/admin/pay/<token>`. QR codes shown before upgrading stop working, so finish or cancel open checkouts first.
