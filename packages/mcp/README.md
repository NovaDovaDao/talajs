# @talajs/mcp

A remote [MCP](https://modelcontextprotocol.io) server for Tala. Merchants add it to Claude as a **custom connector** (or to any MCP client), sign in through Tala, choose a business, and ask:
- "How many espresso beans do I have?"
- "How did the milk options sell last month?"
- "What were yesterday's sales by item?"

- **As the person, never more.** Every tool calls Tala's REST API in-process as the signed-in person: the same role and store checks, validation and data as the admin. A connection is bound to one business and to the scopes the person allowed. Removing someone, or disconnecting the app, takes effect on its next request.
- **Built for Workers.** Stateless Streamable HTTP (protocol 2025-11-25), one database client per request, no Durable Objects.
- **Changes need a yes.** Write tools only *propose* one change at a time, with a before/after diff. `apply_proposal` applies it after the person confirms: in the chat by default, or by pressing Approve in Tala when the business requires it.

```ts
import { createTalaAuth } from '@talajs/auth'
import { createTalaMcp, talaWellKnown } from '@talajs/mcp'

const auth = createTalaAuth<Env>({
  …,                                                     // as in @talajs/auth
  oauth: (env) => ({ resource: `${env.PUBLIC_ORIGIN}/tala/mcp`, adminPath: '/admin' }),
})

const mcp = createTalaMcp<Env>({ db, auth })
app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env, c.executionCtx))
app.get('/.well-known/*', (c) => talaWellKnown({ auth })(c.req.raw, c.env))
```

Then, in a Cron Trigger, `cleanupOAuthClients(db)` from `@talajs/auth` removes apps that registered but were never used.

See [`docs/mcp.md`](../../docs/mcp.md) for setup, connecting Claude, the tools, and limits.

## Tools

| Tool | What it answers |
|---|---|
| `get_business_overview` | Stores, currencies, time zones, tax rates, your role. |
| `list_categories` | Menu categories. |
| `list_items`, `get_item` | Items, variants, prices and picture links; an item's modifier groups and options. |
| `list_modifier_groups`, `get_modifier_group` | Groups, options, price changes, which items use them. |
| `list_stock_levels`, `get_stock_level` | Stock by name ("espresso" finds "Espresso beans (Bourbon)") and recent movements. |
| `sales_summary` | Sales for a date range, by day, item, payment method or discount. |
| `list_promotions` | Promotions and promo codes, with their uses and what they've taken off. |
| `modifier_usage` | How often each option is chosen per item, and options never chosen. |
| `list_orders`, `get_order` | Recent orders and tabs. |

All read tools need `tala:read` and work for any role; the API still limits people to their own stores.

| Write tool (`tala:write`) | Role |
|---|---|
| `propose_stock_adjustment` | Staff |
| `propose_item_change`, `propose_modifier_group_change`, `propose_category_change`, `propose_promotion_change` | Manager |
| `get_proposal`, `discard_proposal`, `apply_proposal` | As the proposal needs |

## Options

| Option | |
|---|---|
| `db` | The same per-request client factory as `createTalaApp`. |
| `auth` | Your `createTalaAuth` instance, with `oauth` set. |
| `events` | The event queue, as for `createTalaApp`, for events from applied changes. |
| `images` | The same `images` as `createTalaApp`, so tools can link to item pictures. Links point at the API next to this server (`/tala/mcp` → `/tala`) unless `images.publicUrl` is set. |
| `allowedOrigins` | Browser origins allowed to call the server. Claude calls server to server and needs none. |
| `rateLimitPerGrant` | Requests a minute per connection. Default 60. |
| `rateLimitPerBusiness` | Requests a minute per business. Default 300. |
| `tools` | Replace or extend the tool list (see `@talajs/mcp/tools`). |
