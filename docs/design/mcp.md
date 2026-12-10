# Design: an MCP server for merchants (`@talajs/mcp`)

Status: **approved** (2026-11-29), with every recommendation in §10 accepted. Phase 1 (0.2.1, connect and read) and phase 2 (0.2.2, proposals and writes) are implemented.

Changes made during phase 1:
- **Tools call the REST API in-process as the person** rather than the domain functions directly. Role checks, validation and response shapes are then exactly the admin's, with nothing duplicated. To support this, the API gained identities bound to one tenant and to read-only scopes, enforced before any route runs.
- **The chosen business is stored on the sign-in session** (`tala_auth.session.active_tenant_id`). Better Auth's business-choice hook only sees the user and the session.
- **Refresh tokens carry `offline_access`**, so a connection outlives the browser session it was made in: signing out doesn't disconnect Claude.
- **Connected apps with Disconnect** moved forward from 0.2.3 to 0.2.1, on the account page: shipping a connection with no way to end it wasn't acceptable. The owner's whole-business view stays in 0.2.3.
- **Per-IP limits raised** on the OAuth token (120 a minute) and registration (20 a minute) endpoints, because every Claude user connects from Anthropic's small shared IP range.
- **DCR only.** The admin's sign-in returns to the authorize URL after the emailed link.

Changes made during phase 2:
- **One operation per proposal**, each mapping to one REST write and its input schema (`ProposalChange` in `@talajs/contracts`). Each applies atomically through the same domain function, and the diff stays readable. Several changes are several proposals.
- **Staleness is checked by fingerprint**: a hash of the target's current state (the item with its variants, the group with its options, the category; for a recount, the count). That covers every way it could change, not only an `updatedAt`.
- **Proposals are a REST resource** (`/v1/tenants/{id}/proposals`). The MCP tools, the admin's approve page and the future chat all use the same endpoints.
- **Approve refuses delegated identities** (anything with scopes or a tenant binding), so a connected app can't approve its own proposal even as the same person.
- **An Activity page** in the admin shows the audit log to managers and owners; the API already allowed them to read it.

## 1. Goal

A merchant adds `https://<their host>/tala/mcp` as a **Claude custom connector**, signs in through Tala, picks a business, and from then on asks things like "how many espresso beans do I have?" or "is my milk modifier group set up well for espresso drinks? If not, suggest a change and apply it." Other MCP clients work the same way. Nothing is specific to one business.

Decided already (2026-11-29):
- A new package, `@talajs/mcp`, exporting `createTalaMcp`.
- OAuth only; no API keys in this release line.
- Writes are confirmed in the chat by default (propose, then apply), and a business can require approval in the admin instead.
- Shipped in phases, each a **patch** release: 0.2.1, 0.2.2, 0.2.3 (§9).

## 2. What the docs say (checked 2026-11-29)

| Topic | Finding | Consequence |
|---|---|---|
| Claude connectors: spec | Claude follows the 2025-03-26, 2025-06-18 and 2025-11-25 authorization specs. Streamable HTTP is recommended; HTTPS on port 443 only. | Target **2025-11-25**. |
| Claude connectors: auth | Callback `https://claude.ai/api/mcp/auth_callback`. A `401` with `WWW-Authenticate: Bearer resource_metadata="…"` is required, and the metadata `resource` must equal the MCP URL exactly. PKCE S256 always. Refresh is reactive on 401 and up to 5 minutes before expiry; rotated refresh tokens are expected; refresh failures must be `invalid_grant`. Token endpoint must accept form-encoded bodies. 10-second budget for discovery, registration and token calls. | Matches Better Auth's provider; the 10-second budget rules out slow cold paths on the token endpoint. |
| Claude connectors: client registration | Uses Client ID Metadata Documents (CIMD) when the server advertises them, otherwise dynamic client registration (DCR). Users can also paste their own client id. | DCR now; CIMD later (§3). |
| Claude connectors: approval | Every tool must have a `title`, and `readOnlyHint: true` or `destructiveHint: true`. Claude may ask before calling, depending on user and org settings; users can choose "Allow always". Elicitation isn't documented. | Hints are necessary but not sufficient, as expected. |
| Claude connectors: network | Requests come from Anthropic's servers (`160.79.104.0/21`), never the browser. Tool results up to about 150,000 characters; 240-second timeout. | CORS is irrelevant for Claude; cap results well below the limit. |
| MCP spec | Latest is **2026-07-28**: no sessions, no `initialize` handshake, DCR deprecated in favour of CIMD. Servers must validate `Origin`, must check that tokens were issued for them (RFC 8707), and must not pass tokens through. | Claude isn't on 2026-07-28 yet; the server must serve 2025-11-25 clients. Origin and audience checks are required either way. |
| MCP SDK | `@modelcontextprotocol/sdk` 1.32 (v1, security fixes for 6+ months) has a fetch-based, stateless Streamable HTTP transport and a Workers-safe JSON-schema validator (`CfWorkerJsonSchemaValidator`; the default `ajv` generates code, which Workers forbid). v2 (`@modelcontextprotocol/server` 2.4) implements 2026-07-28 with a "legacy stateless" mode for older clients. | Spike both against a 2025-11-25 client; prefer v1 unless v2's legacy mode is solid (§10.1). |
| Better Auth | 1.7 core no longer has the `mcp` or `oidcProvider` plugins. **`@better-auth/oauth-provider` 1.7.27** matches our pinned Better Auth (no upgrade, no release-age exemption). `@better-auth/mcp` and `@better-auth/cimd` exist only as 1.8 betas. | Use `@better-auth/oauth-provider` directly. |
| Better Auth OAuth provider | DCR (`allowDynamicClientRegistration`, `allowUnauthenticatedClientRegistration`); PKCE S256; RFC 8707 resources with per-client linking; rotating refresh tokens with reuse detection; RFC 8414 and OIDC discovery helpers; custom login and consent pages; **`postLogin` step whose choice becomes the consent's `referenceId`**, which tokens carry; **`disableJwtPlugin` for opaque access tokens** (deleted on revoke); consent list/delete APIs. | Business choice = `referenceId`; opaque tokens make revocation immediate. |
| Better Auth gaps | No automatic cleanup of unused DCR clients. No API to list or revoke a user's tokens for one client. Custom model names through a `schema` option exist, but Prisma use isn't documented; on Postgres with Prisma, each `resources` entry must set `allowedScopes`. | Cron cleanup; Connected apps reads and revokes token rows directly; spike the Prisma model names. |

## 3. Sign-in: OAuth 2.1 on Better Auth

`@talajs/auth` gains the OAuth provider, off unless enabled:

```ts
const auth = createTalaAuth<Env>({
  …,
  oauthProvider: {
    resource: (env) => `${env.PUBLIC_ORIGIN}/tala/mcp`,   // the MCP URL, exactly
    adminUrl: (env) => `${env.PUBLIC_ORIGIN}/admin`,      // login, business and consent screens
  },
})
```

- **Plugin settings:**
  - `disableJwtPlugin: true`: opaque access tokens only.
  - Scopes `openid`, `tala:read`, `tala:write`, plus `offline_access` if refresh tokens need it.
  - Access tokens live **15 minutes**, refresh tokens 30 days, rotated with a short reuse interval.
  - DCR is open, with `clientRegistrationAllowedScopes` limited to Tala's scopes. Every registered client is linked to the one MCP resource.
  - `validateRedirectUri` stays exact-match.
- **Client registration:** DCR now. Claude falls back to it, and the 1.7 line has nothing else. Switch to CIMD when `@better-auth/cimd` is stable.
  - A DCR client is unprivileged until a person consents: it can only start an authorize flow.
  - A cleanup job deletes clients that have no consent after 24 hours. It's exported as `cleanupOAuthClients()` and called from the host's cron.
- **The authorize flow:**
  1. **Sign in.** The existing admin sign-in: magic link (or password), still invite-only. An unknown email still gets no account and no email.
  2. **Choose a business** (the `postLogin` step). One active membership is chosen automatically; several show a picker. The choice becomes the consent's `referenceId`, so each grant and its tokens belong to exactly one business.
  3. **Consent.** The screen shows:
     - the client's name, clearly marked as self-declared;
     - the business;
     - in plain words, what the connection can do, from the user's **current role** and the requested scopes. For example: "Read your menu, stock and sales" and "Propose menu and stock changes for you to approve".

     Approve or deny.
- **Using a token:** every MCP request resolves the opaque token in-process (no network hop). It must be:
  - not expired or revoked;
  - issued for this resource (RFC 8707);
  - tied to an active membership in its business.

  Its rights are the membership's **current** role, narrowed by the scopes. That's the same tenant middleware the REST API uses, so a demoted or removed person loses access on the next call.
- **Discovery:**
  - `createTalaMcp` answers unauthenticated calls with a `401` and `WWW-Authenticate: Bearer resource_metadata="…", scope="tala:read"`, and a `403 insufficient_scope` when a write tool lacks `tala:write`.
  - A small `talaWellKnown()` handler serves the protected-resource metadata, both path-suffixed (`/.well-known/oauth-protected-resource/tala/mcp`) and at the root, plus the authorization-server metadata at `/.well-known/oauth-authorization-server/tala/auth`.
  - The host mounts it at `/.well-known/*`. Tala doesn't assume it owns the origin root, and the README shows how to merge it with the host's own `.well-known` files.
- **Connected apps** (admin, §7):
  - Everyone sees their own grants per business: client, scopes, last used.
  - Owners also see everyone's grants in the business.
  - **Revoke** deletes the consent, the refresh tokens and the opaque access tokens for that person, client and business, so it takes effect on the next call.

## 4. The MCP server

```ts
import { createTalaMcp, talaWellKnown } from '@talajs/mcp'

const mcp = createTalaMcp<Env>({ db, auth })     // the same createDb and createTalaAuth instances
app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env, c.executionCtx))
app.get('/.well-known/*', (c) => talaWellKnown({ auth })(c.req.raw, c.env))
```

- **Transport:** stateless Streamable HTTP on one URL. Each request gets a fresh server and its own database client, the same per-request pattern as the API and auth. There are no Durable Objects and no session state. GET returns 405.
- **Validation and limits:**
  - `Origin` is validated (absent is fine; Claude calls server to server). Any other origin needs `allowedOrigins`.
  - JSON-schema validation uses the Workers-safe validator.
  - **Rate limits:** per token (60 calls a minute) and per business (300 a minute), on the existing Postgres limiter.
  - **Result caps:** at most 100 rows or about 50,000 characters, whichever comes first. Longer results return the API's `nextCursor`, and the tool accepts `cursor`.
  - **Errors:** messages come from `HttpError` codes, which already carry no secrets or other tenants' data. Unexpected errors become "Internal error" and are logged server-side.

## 5. Tools

**Defined once, transport-neutral.** Each tool is `{ name, title, description, scope, role, input (Zod), annotations, run(ctx, input) }`, where `ctx` is the caller's `TenantContext`. Handlers call the same domain functions the REST routes do. `@talajs/mcp` adapts them to MCP, and the future admin chat can import the same list from `@talajs/mcp/tools` without the MCP SDK.

**Filtering:**
- `tools/list` shows only what the caller's current role and the token's scopes allow.
- Every call checks both again.
- Write tools also run the same `requireRole` level as the matching REST route.

**Results** are compact JSON:
- ids plus names;
- money as `{ minor, formatted }`;
- times in the store's time zone, with the offset.

They come back as `structuredContent` and as a JSON text block.

Read tools (STAFF+, `tala:read`, `readOnlyHint`):

| Tool | What it does |
|---|---|
| `get_business_overview` | Business, stores (time zone, currency, tax-inclusive), tax rates. |
| `list_categories` | Categories. |
| `list_items`, `get_item` | Menu items with variants and prices; `get_item` attaches modifier groups and options. Search by name. |
| `list_modifier_groups`, `get_modifier_group` | Groups, options, price deltas, min/max, the items using them. |
| `list_stock_levels`, `get_stock_level` | Search by name, so "espresso" finds "Espresso beans (Bourbon)". Includes what draws on it (variants and modifiers linked to it) and recent movements. |
| `sales_summary` | For a date range in the store's time zone: totals by day, by item, by payment method, or by discount. |
| `list_promotions` | Promotions and codes, with uses and the total taken off. |
| `modifier_usage` | For a date range: how often each option of each modifier group was chosen, per item, from the order-line snapshots. It makes "is this group set up well?" answerable from data. |
| `list_orders`, `get_order` | Recent orders and tabs with lines, payments and refunds. |

Write tools (`tala:write`; role as the REST route; `destructiveHint` on apply):

| Tool | Role |
|---|---|
| `propose_stock_adjustment` | STAFF+ |
| `propose_item_change` (fields, variants: add, change, archive) | MANAGER+ |
| `propose_modifier_group_change` (fields, options: add, change, archive; item links) | MANAGER+ |
| `propose_category_change` | MANAGER+ |
| `propose_promotion_change` | MANAGER+ |
| `apply_proposal`, `discard_proposal`, `get_proposal` | as the proposal's own role |

No writes to tax rates, stores, members, payments or orders in this release.

## 6. Proposals

`tala.mcp_proposal` is tenant-scoped (migration `0003`). Each row holds:
- `id`, `membership_id`, `client_id`;
- `kind`, `target_type`, `target_id`, `base_updated_at` (or the base stock count);
- `change` (JSON, already validated against the REST contract);
- `diff`: a human-readable before/after, per field;
- `status`: PENDING, APPROVED, APPLIED, DISCARDED or EXPIRED;
- `result`, `expires_at` (15 minutes), `approved_by`, `applied_at`.

**Lifecycle:**
1. **Propose.** `propose_*` validates the change as the REST endpoint would, then stores the proposal without applying it. It returns the diff and the proposal id. Its description tells the model to show the diff and get an explicit yes before calling `apply_proposal`.
2. **Apply.** `apply_proposal(id)` applies only if all of these hold:
   - the same person and business;
   - not expired;
   - the person's current role still allows it;
   - the target is unchanged since the proposal.

   The checks and the write happen in one transaction, through the same domain functions as REST, and a conditional status update makes apply idempotent. A second apply returns the first result.
3. **Discard.** `discard_proposal(id)` marks it discarded.

**Stock changes record their intent** rather than a version, because sales move counts all the time:
- **Received or used** (a delta) applies regardless.
- **Recount** ("set to 5") applies only if the count hasn't changed since the proposal, and otherwise asks for a fresh proposal.

**Approval mode**, per business (`tenant.write_approval`, settable by the owner):
- `chat` (default): the model asks, and the person says yes in the chat.
- `admin`: `propose_*` also returns a link, `<admin>/t/<business>/proposals/<id>`. `apply_proposal` succeeds only after the same person has pressed **Approve** on that page while signed in. It's the only mode that doesn't depend on the client or the model. The page shows the same diff, and the future admin chat's confirm cards reuse it.

**Audit:**
- Each proposal created, approved, applied, discarded or failed is written to the tenant's `audit_log`, as `mcp.proposal.*` with the person, the OAuth client, the tool, the input and the result.
- Reads aren't logged.
- The audit log becomes readable by MANAGER as well as OWNER.

## 7. Admin

- **Connected apps:** the person's grants, with Revoke. Owners get an "Everyone" tab.
- **Proposals:** the approve page, plus a list of recent proposals.
- **Settings:** write approval in chat or in the admin (owner only).
- **New public screens** used by the OAuth flow: choose a business, and consent. Sign-in is the existing screen with a return to the flow.

## 8. Inventory: what the data can and can't say

Sales **do** take stock today, when a variant or a modifier option is linked to a stock level: selling an oat-milk latte takes one from "Oat milk". What's missing is **recipes**. A link is one unit per sale, so "18 g of beans per shot" or "one coffee uses beans *and* a cup" can't be expressed. Espresso beans move only if something is linked to them, and only one unit at a time.

The stock tools say this in their descriptions and results ("tracked by manual counts and N linked items"), so the model doesn't over-trust a count. Recipes are a follow-up.

## 9. Phases (each a patch release)

1. **0.2.1, connect and read:**
   - OAuth provider, consent and business choice, `.well-known`, `createTalaMcp`;
   - the read tools; the DCR cleanup job;
   - the Claude connector documentation.
2. **0.2.2, write:** proposals, the write tools, approval modes, the admin proposal page and audit entries.
3. **0.2.3, manage:** Connected apps, the owner view and the settings.

**Spike first (go/no-go), before 0.2.1:**
- Better Auth's OAuth provider in workerd with Tala's Prisma client and custom model names.
- DCR, then authorize with PKCE through a magic-link session.
- The `postLogin` business choice, consent, token, refresh rotation, and resolving opaque tokens in-process.
- An MCP SDK server, stateless, answering a 2025-11-25 client.
- The bundle size.

If the provider can't use Prisma model names cleanly, its tables go in under its default names in `tala_auth`.

**Tests:** in workerd, everything in the brief except API keys:
- the OAuth flow: wrong audience, business A's token on business B, demotion taking effect at once, revocation;
- `tools/list` per role and scope;
- every proposal path, including the admin-approval mode;
- audit entries.

Plus an end-to-end run with the SDK client against `wrangler dev`.

## 10. Decisions (approved 2026-11-29)

1. **SDK:** v1 (`@modelcontextprotocol/sdk` 1.32) now; move to v2 once Claude supports 2026-07-28.
2. **Token lifetimes:** 15-minute opaque access tokens, 30-day rotating refresh tokens.
3. **Audit log:** MANAGER and OWNER can read the whole log.
4. **Admin approval:** only the person who made the proposal can approve it.
5. **Packages:** the OAuth provider in `@talajs/auth`; the MCP server and tools in `@talajs/mcp`, which depends on `@talajs/auth`.
