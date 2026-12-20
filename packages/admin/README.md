# @talajs/admin

Tala's admin web app: React 19, Vite, Tailwind 4 and [shadcn/ui](https://ui.shadcn.com). It's a static build configured at runtime, so one published `dist/` works for every deployment.

## Screens

| Section | What it covers |
|---|---|
| Overview | Open tabs, out-of-stock items and the review count. Managers also see today's sales, orders, average order and tips against the same weekday last week, and charts: today by hour against a typical day, the last 14 days, busy hours, best sellers and how people paid |
| Register | A touch-first web point of sale (tiles show the item's main picture), from phones to landscape tablets: the total and Charge always in view, items added only on a deliberate tap (with Undo), a modifier sheet sized for fingers, tabs, tables (once a store has some: Tabs opens the floor, with each section's tables, bar tabs and a Mine filter; a tab can repeat its last round, move to another table, move items to another check, merge, or be handed to another server), split tender (split evenly, cash with change, card on your own terminal, USDC), a customer on the sale with their loyalty points, and a receipt. **Counter mode** shows it full screen without the admin's menus and keeps the screen on. The **customer display** opens a second window, for a monitor facing the customer: their order as it's rung up, what's left to pay, the QR code for phone payments, and their change. It needs no sign-in, and it must be in the same browser on the same computer. The screens come from `@talajs/register`, shared with the POS app |
| Orders & tabs | Open tabs, open, completed and voided orders; an order page with lines, voids, cash payments, completing, refunds and the customer link |
| Customers | Search and tag filter; a customer page with contact details, notes, order history and loyalty points (balance, history, adjustments by managers, who referred them) |
| Loyalty | The points program (owners change it): points per unit spent and for a unit off, minimum order, a cap per order, faster earning for regulars, and referral points. At the register, the pay screen puts a customer on the sale and spends their points |
| Items, Categories, Modifiers, Tax rates | The menu: items with variants (sizes), pictures, categories, modifier groups with selection rules, stock links and tax. Pictures are shrunk in the browser before upload, which also removes where a phone photo was taken |
| Inventory | Stock per store: receive, adjust, recount, and the movement history |
| Stores | Locations, the kitchen screen setting, online orders, the floor (sections and tables, placed on a grid by clicking a square), and per store which items are sold and at what price |
| Kitchen | Tickets for the kitchen or bar, when a store turns it on. It starts with what's sold from then on |
| Registers | Pair a register with a one-time code, re-pair, revoke, last seen |
| Review queue | What registers recorded offline that needs a person: conflicts, stock below zero, payment mismatches |
| Team | Members, roles and store access (owners only) |

What a screen shows follows the signed-in member's role and stores, matching what the API allows.

## Serving it

Serve `dist/` from Workers static assets with `serveAdmin` (exported from `@talajs/admin`). It mounts the admin under any path, answers `tala-admin.json` from your Worker's env, and falls back to the app shell for in-app routes:

```ts
import { serveAdmin } from '@talajs/admin'

const admin = serveAdmin<Env>({
  basePath: '/admin',
  assets: (env) => env.ADMIN,
  config: { apiBase: '/tala', auth: { mode: 'access' } },
})
app.all('/admin/*', (c) => admin(c.req.raw, c.env))
```

```jsonc
// wrangler.jsonc
"assets": { "directory": "node_modules/@talajs/admin/dist", "binding": "ADMIN", "run_worker_first": true }
```

`run_worker_first` matters: without it, the asset layer could answer requests meant for the API or your own routes.

### The customer's checkout page

Payments the customer completes (USDC, Wompi) carry a `checkoutUrl`, `/pay/<token>` by default, which the register shows as a QR code. Serve that page with `serveCheckout`. It's a small page of its own, built from the same `dist/`: no admin, sign-in or menus, and only the code the page needs.

```ts
import { serveCheckout } from '@talajs/admin'

const checkout = serveCheckout<Env>({ assets: (env) => env.ADMIN, apiBase: '/tala' })
app.get('/pay/*', (c) => checkout(c.req.raw, c.env))   // before the admin, if it's mounted at /
```

- `basePath` (default `/pay`) must match `checkout.url` in `createTalaApp`. `apiBase` is where the API is mounted, a path or a full URL.
- The page sends `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` (the token is in the path), `Cache-Control: no-store` and a strict Content Security Policy. An unknown or expired token shows a short message, never the admin.
- Keep it outside Cloudflare Access: customers don't sign in.

### The storefront widget (`<tala-shop>`)

A shopping bag that floats over the business's website and takes online orders (see Online channels in the admin). Serve the script with `serveShop`:

```ts
import { serveShop } from '@talajs/admin'

const shop = serveShop<Env>({ assets: (env) => env.ADMIN })
app.on(['GET', 'HEAD', 'OPTIONS'], '/shop/*', (c) => shop(c.req.raw, c.env))
```

Then paste the snippet from the channel's **Embed** button into the website:

```html
<script type="module" src="https://cafe.example/shop/shop.js"></script>
<tala-shop key="pk_…" store="main" api="https://cafe.example/tala"></tala-shop>
```

- The menu, cart, checkout (email first, then pickup time) and the order's status, in a shadow root, so the site's CSS doesn't reach it. The cart and the last order survive a reload.
- Theme it with custom properties on the element: `--tala-accent`, `--tala-accent-text`, `--tala-surface`, `--tala-text`, `--tala-font`, `--tala-radius`. Without them, the channel's own colors, logo and name (set in the admin) apply.
- Pickup as soon as possible, later today, or on a later day when the store takes orders ahead.
- After placing the order: a promo code, points (signed in) and a tip, then the ways to pay.
- With `shopAccounts` on the API, a person icon signs customers in with a code by email. They see their points and past orders, with **Order again**. A sign-in link opens the website with `#tala-sign-in=…`, and the widget signs in from it.
- The bag jiggles once after the page loads and every few seconds while the cart has something, except for people who ask for reduced motion.
- Payment opens the checkout page in a new tab. The order's status page, linked from its emails, is part of the checkout page at `/pay/order/<token>`.

### Languages

The widget, the checkout page and the order status page are in English until you add a language. A language is a *pack*: `{ locale, messages }`, where `messages` maps each key of the `ShopMessages` catalog (`@talajs/contracts/i18n`) to a string or a function of its values. Tala ships no packs; a complete Spanish one to start from is [`src/shop/locales/es.ts`](src/shop/locales/es.ts). Design: [`docs/design/shop-i18n.md`](../../docs/design/shop-i18n.md).

```js
// es.js, served from your site
const pack = {
  locale: 'es',
  messages: {
    'bag.orderOnline': 'Pedir en línea',
    'bag.yourOrder': ({ count }, f) =>
      `Tu pedido, ${count} ${f.plural(count, { one: 'producto', other: 'productos' })}`,
    'menu.from': ({ price }) => `desde ${price}`,
    // …every key you translate; the rest stays English.
  },
}
;(globalThis.talaShopLocales ??= []).push(pack)
globalThis.dispatchEvent(new Event('tala-shop-locale'))
```

- **The widget:** load the pack's script before or after `shop.js`, in any order. The widget's language is its `lang` attribute, else the page's `<html lang>`, else English. `es-SV` uses an `es-SV` pack, then `es`, then English, key by key, so a regional pack only needs what differs. Changing `lang` re-renders without emptying the bag. Once `shop.js` has loaded, `customElements.get('tala-shop').register(pack)` works too.
- **Dates and money** follow the language (`4,50 US$`, `viernes, 18 de diciembre a las 10:30`), in the store's time zone.
- **The checkout and status pages** use the order's language, then `?lang=`, then the browser's, then English. Pass the packs' script URLs (paths on this host or https URLs) to `serveCheckout`; they load before the page and their hosts are allowed in its Content Security Policy:

  ```ts
  serveCheckout<Env>({ assets: (env) => env.ADMIN, apiBase: '/tala', locales: ['/locales/es.js'] })
  ```

  Serve those files yourself (`serveCheckout` only serves the page's own assets).
- **Errors** from the API carry a `messageCode`, shown in the customer's language.
- **Type-check a pack** in TypeScript with `satisfies ShopMessages` (every key, the right values) or `Partial<ShopMessages>`; in JavaScript, with `/** @type {import('@talajs/contracts/i18n').ShopLocalePack} */`. In development builds, the widget warns in the console for each key a pack is missing.
- The emails are translated on the server: see "Languages" in the `@talajs/api` README.

## Runtime config (`tala-admin.json`)

```json
{ "apiBase": "/tala", "auth": { "mode": "access" } }
```

| `auth.mode` | Sign-in |
|---|---|
| `access` | Cloudflare Access protects the admin and the API; the browser's Access cookie does the rest. |
| `oidc` | Authorization code + PKCE with any OIDC provider: `{ "mode": "oidc", "issuer": "…", "clientId": "…", "audience"?: "…" }`. Register `<admin URL>/auth/callback` as a redirect URI. |
| `token` | Paste a bearer token (a service token or an OIDC access token). For development. |

## Development

```sh
pnpm dev     # Vite on 127.0.0.1:5173, proxying /tala to the example worker on :8787
pnpm build   # dist/ (the app and dist/shop/shop.js) and server/ (serveAdmin, serveCheckout, serveShop)
pnpm test
```

Other servers on those ports? Pick others for both: `TALA_ADMIN_PORT=5199 TALA_API_PORT=8799 pnpm dev`
here, and `TALA_API_PORT=8799 pnpm dev` in `examples/worker`.

Components live in the private `@talajs/ui` package (`packages/ui`), shared with the register screens, and are managed by the shadcn CLI there (`pnpm --filter @talajs/ui exec shadcn add <component>`). The repo's `.mcp.json` registers the shadcn MCP server for Claude Code, pointed at this package.
