# MCP: managing a business from Claude

Tala can serve a remote MCP server, so the people who run a business can work with it from Claude (as a custom connector) or from any other MCP client, as themselves. This release is **read-only**: menu, stock, orders and sales. Write tools come in a later release, as proposals people confirm before anything changes.

## 1. Mounting

It needs built-in sign-in (`@talajs/auth`) with the OAuth provider turned on, the MCP handler, and the discovery documents at the origin root:

```ts
import { cleanupOAuthClients, createTalaAuth } from '@talajs/auth'
import { createTalaMcp, talaWellKnown } from '@talajs/mcp'

const auth = createTalaAuth<Env>({
  db,
  secret: (env) => env.BETTER_AUTH_SECRET,
  baseURL: (env) => `${env.PUBLIC_ORIGIN}/tala/auth`,
  mailer,
  oauth: (env) => ({ resource: `${env.PUBLIC_ORIGIN}/tala/mcp`, adminPath: '/admin' }),
})

app.on(['GET', 'POST'], '/tala/auth/*', (c) => auth.handler(c.req.raw, c.env, c.executionCtx))

const mcp = createTalaMcp<Env>({ db, auth })
app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env, c.executionCtx))

const wellKnown = talaWellKnown<Env>({ auth })
app.get('/.well-known/*', (c) => wellKnown(c.req.raw, c.env))

export default {
  fetch: app.fetch,
  // Remove apps that registered but were never used.
  async scheduled(_c, env, ctx) {
    const client = db(env)
    ctx.waitUntil(cleanupOAuthClients(client).finally(() => client.dispose()))
  },
}
```

**Getting the details right:**
- `oauth.resource` must be the MCP URL exactly as clients use it: scheme, host, path, no trailing slash. Tokens are bound to it.
- `adminPath` is where the admin is served. The sign-in, business-choice and consent screens live there (`/oauth/sign-in`, `/oauth/business`, `/oauth/consent`). The admin must run in `better-auth` mode on the same origin.
- **Discovery documents.** `talaWellKnown` answers only Tala's paths and returns 404 for anything else. If you serve your own `.well-known` files, try yours first and fall back to it. It serves:
  - `/.well-known/oauth-protected-resource/tala/mcp`, plus the root `/.well-known/oauth-protected-resource` (RFC 9728);
  - `/.well-known/oauth-authorization-server/tala/auth` (RFC 8414);
  - `/.well-known/openid-configuration/tala/auth`.
- Run `tala-db migrate`; migration `0003` adds the OAuth tables.
- Don't put Cloudflare Access in front of `/tala/mcp`, `/tala/auth`, `/admin` or `/.well-known`. Claude calls from Anthropic's servers, and people sign in through the admin.

## 2. Connecting Claude

1. In Claude: **Settings → Connectors → Add custom connector**. Enter `https://<your host>/tala/mcp` and leave the OAuth client settings on automatic. Claude registers itself; its callback is `https://claude.ai/api/mcp/auth_callback`.
2. Claude opens Tala's sign-in. The person signs in as usual, with an emailed link (or a password, if enabled). Only people who already belong to a business can sign in; an unknown email gets no account and no email.
3. With several businesses, they choose one. Each connection is for exactly one business; to use another, add the connector again.
4. The consent screen names the app (as the app describes itself), the business, what it can do, and that it acts as them with their role. **Allow** sends them back to Claude.

From then on Claude refreshes its access itself:
- Access tokens last 15 minutes. Refresh tokens last 30 days and rotate on every use.
- Signing out of Tala does **not** disconnect Claude. Disconnect it under **Your account → Connected apps**, which takes effect on Claude's next request.
- A connection also stops working at once if the person is removed from the business. If they're demoted, it continues with the lower role.

## 3. Tools

| Tool | Role | What it answers |
|---|---|---|
| `get_business_overview` | Staff | Stores, currencies, time zones, tax rates, your role. Models are told to call it first. |
| `list_categories` | Staff | Menu categories. |
| `list_items`, `get_item` | Staff | Items, variants, prices; an item's modifier groups with options and price changes. |
| `list_modifier_groups`, `get_modifier_group` | Staff | Groups, options, which items use them. |
| `list_stock_levels`, `get_stock_level` | Staff | Stock by name (partial, case-insensitive) and recent movements. |
| `sales_summary` | Staff | Completed sales between two dates in the store's time zone, by day, item or payment method. |
| `modifier_usage` | Staff | Per item: units sold, how often each option was chosen and its share, and options never chosen. |
| `list_orders`, `get_order` | Staff | Recent orders and tabs with lines, payments and refunds. |

**Results:**
- Results are compact JSON: ids with names, money as `{ minor, formatted }`, and times in the store's time zone with the offset.
- Lists return up to 100 rows with a `nextCursor`.
- Results over about 50,000 characters are refused, with a hint to narrow the query.
- Errors come back as tool errors with the API's code and message, never internal details.

**Inventory: what the numbers mean.** Sales take stock when a variant or modifier option is linked to a stock level: selling an oat-milk latte takes one from "Oat milk". Tala has no recipes yet, so ingredients used in amounts ("18 g of beans per shot") only change when counted by hand. The stock tools say this in their descriptions, so models don't over-trust a count.

## 4. Security model

- **No second permission system.** Tools call Tala's REST API in-process as the person, so the API's role and store checks apply unchanged.
  - The identity is bound to the connection's business: other businesses answer "not found".
  - Its scopes are enforced before any route runs: without `tala:write` the API refuses every write.
- **Checked on every request.** Each MCP request (stateless) re-checks the token (unexpired, not revoked, issued for this MCP URL, from an enabled app) and the person's current membership.
  - `tools/list` shows only the tools the role and scopes allow.
  - Tokens are opaque and stored hashed. A token issued for another deployment's MCP URL is refused.
- **Rate limits** live in Postgres and are exact across Worker isolates:
  - per connection: 60 requests a minute;
  - per business: 300 a minute.
  - Claude connects from a small shared IP range (`160.79.104.0/21`), so the OAuth endpoints' per-IP limits are raised: 120 token requests and 20 registrations a minute per address.
- **Origin checks.** Requests with an unknown browser `Origin` are refused; Claude calls server to server.
- **Registered apps** can do nothing until a person signs in and consents. Ones never used are removed by `cleanupOAuthClients` after 24 hours.
