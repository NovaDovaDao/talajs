# MCP: managing a business from Claude

Tala can serve a remote MCP server, so the people who run a business can work with it from Claude (as a custom connector) or from any other MCP client, as themselves. They can ask about the menu, stock, orders and sales. They can also have the assistant **propose** changes to the menu, modifiers, categories and stock, which apply only after they confirm (§4).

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
- **Owners** see every app connected to the business, by whom, and when it was last used, under **Team → Connected apps**. They can disconnect any of them; the person stays on the team. Connecting and disconnecting are recorded in **Activity**.
- A connection also stops working at once if the person is removed from the business. If they're demoted, it continues with the lower role.

## 3. Tools

| Tool | Role | What it answers |
|---|---|---|
| `get_business_overview` | Staff | Stores, currencies, time zones, tax rates, your role. Models are told to call it first. |
| `list_categories` | Staff | Menu categories. |
| `list_items`, `get_item` | Staff | Items, variants, prices; an item's modifier groups with options and price changes. |
| `list_modifier_groups`, `get_modifier_group` | Staff | Groups, options, which items use them. |
| `list_stock_levels`, `get_stock_level` | Staff | Stock by name (partial, case-insensitive) and recent movements. |
| `sales_summary` | Staff | Completed sales between two dates in the store's time zone, by day, item, payment method or discount. |
| `list_promotions` | Staff | Promotions and promo codes: when each applies, what it gives, its uses and what it has taken off. |
| `modifier_usage` | Staff | Per item: units sold, how often each option was chosen and its share, and options never chosen. |
| `list_orders`, `get_order` | Staff | Recent orders and tabs with lines, payments and refunds. |
| `who_is_working` | Manager | Who is clocked in now or at a given time, per store, and who is on a break. |
| `list_shifts` | Staff | Worked shifts between two business days, for a person or a store. Staff see only their own. |
| `hours_summary` | Staff | Hours per person for a pay period: worked and break hours, flags, approval and (for those allowed) gross pay. With a person, also each punch's id. |

**Results:**
- Results are compact JSON: ids with names, money as `{ minor, formatted }`, and times in the store's time zone with the offset.
- Lists return up to 100 rows with a `nextCursor`.
- Results over about 50,000 characters are refused, with a hint to narrow the query.
- Errors come back as tool errors with the API's code and message, never internal details.

**Inventory: what the numbers mean.** Sales take stock when a variant or modifier option is linked to a stock level: selling an oat-milk latte takes one from "Oat milk". Tala has no recipes yet, so ingredients used in amounts ("18 g of beans per shot") only change when counted by hand. The stock tools say this in their descriptions, so models don't over-trust a count.

Write tools need the `tala:write` scope and the role the matching admin action needs:

| Tool | Role | What it does |
|---|---|---|
| `propose_stock_adjustment` | Staff | Prepare a delivery (receive), a correction (adjust) or a recount. |
| `propose_item_change` | Manager | Prepare one change to an item or one of its variants (create, update, archive; attach modifier groups). |
| `propose_modifier_group_change` | Manager | Prepare one change to a modifier group or one option. |
| `propose_category_change` | Manager | Prepare one change to a category. |
| `propose_promotion_change` | Manager | Prepare a new promotion or code, or change, pause, resume or archive one. |
| `propose_timecard_correction` | Manager | Prepare a fix to someone's punches: add a missing one, move one, or remove a mistaken one. |
| `get_proposal`, `discard_proposal` | Staff | Look at or throw away your own proposal. |
| `apply_proposal` | As the proposal needs | Apply a proposal the person confirmed (`destructiveHint`). |

## 4. Proposals: nothing changes until a person says yes

Writes are two steps.

1. **Propose.** A `propose_*` tool validates one change exactly as the matching REST route would, then stores it without applying it. It stores who proposed it, with which app, the change, and a before/after diff. It returns the summary and the diff, with money shown both ways, e.g. "price change: $0.75 → $0.50". The tool tells the model to show the diff and get an explicit yes.
2. **Apply.** `apply_proposal` applies it through the same domain code as the REST route, only if all of these hold:
   - the person applying is the one who proposed it, in the same business;
   - it was made in the last 15 minutes;
   - their **current** role still allows the change;
   - what it changes is **unchanged** since. Otherwise it answers `target_changed`, and the model should look again and propose afresh.

   Applying twice is harmless: the second call returns the first result.

**How the two kinds of stock change differ:**
- A delivery or correction (a delta) applies whatever the count is now.
- A recount sets the count, so it only applies if the count it was based on hasn't changed.

**Confirming in the chat, or in Tala.** By default the person says yes in the chat, and the assistant applies the change. That depends on the model and the app behaving: Claude may ask before calling a tool, but people can turn that off.

An owner can switch on **Require approval in Tala** (Assistant changes page). Then each proposal comes with a link to its page in the admin, and `apply_proposal` refuses (`approval_required`) until the same person has pressed **Approve** there, signed in as themselves. A connected app can never approve, even as the same person.

**Every step is recorded.** Proposals created, approved, applied, discarded and failed go to the business's audit log, with the person, the app, the change and the result. Managers and owners see it under **Activity**. People see their own proposals under **Assistant changes**.

## 5. Security model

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
