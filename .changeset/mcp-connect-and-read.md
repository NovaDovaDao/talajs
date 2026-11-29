---
"@talajs/contracts": patch
"@talajs/db": patch
"@talajs/api": patch
"@talajs/auth": patch
"@talajs/mcp": patch
"@talajs/admin": patch
---

Connect Claude (and other MCP clients) to a business, read-only for now.

- New `@talajs/mcp`: `createTalaMcp` serves a stateless remote MCP server (Streamable HTTP, protocol 2025-11-25) with read tools: business overview, categories, items, modifier groups, stock levels, sales summary, modifier usage and orders. Tools run as the person through the REST API, so they can never reach more than the person can in the admin. `talaWellKnown` serves the OAuth discovery documents from the origin root. Tool definitions are also exported from `@talajs/mcp/tools`, independent of MCP.
- `@talajs/auth`: `createTalaAuth({ oauth })` turns the deployment into an OAuth 2.1 authorization server for MCP clients, using `@better-auth/oauth-provider` 1.7.27 (no Better Auth upgrade): dynamic client registration, PKCE, opaque 15-minute access tokens bound to the MCP URL and to one business, and 30-day rotating refresh tokens. Also `resolveAccessToken` and `cleanupOAuthClients`. Each grant is for exactly one business, chosen while connecting.
- `@talajs/api`: `?q=` name search on items, stock levels, modifier groups and categories; `GET /reports/sales` and `GET /reports/modifier-usage`; identities can be bound to one tenant and to read-only scopes.
- `@talajs/admin`: the sign-in, business choice and consent screens for connecting an app, and Connected apps (with Disconnect) on the account page.
- Migration `0003_mcp`: run `tala-db migrate`.
