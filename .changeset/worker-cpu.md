---
"@talajs/db": minor
"@talajs/api": minor
"@talajs/auth": patch
"@talajs/mcp": patch
"@talajs/usdc": patch
"@talajs/admin": patch
---
Much less CPU per request on Cloudflare Workers, so far fewer requests fail on the free plan's 10 ms limit.

- `createDb()` now shares one Prisma client per isolate instead of building one for every request, which was most of each request's CPU. Each `TalaDb` still has its own connection, opened on its first query (a request that makes none opens nothing) and closed by `dispose()`. New: `db.run(fn)` makes that connection current, so transactions inside `fn` use it; Tala's request handlers, queue consumer, auth and MCP server already do. `createDb({ url, reuse: false })` restores a client per call. Needs `nodejs_compat`, which `@talajs/db` already needed.
- The public shop menu is kept in memory for up to 15 seconds while the shop takes orders, and is built again as soon as the business changes something. It now sends an `ETag` and answers `If-None-Match` with `304`. A shop key that isn't shaped like one is turned away without a database lookup.
- The register's Online button checks for orders every minute, rather than every 15 seconds, while its tab is hidden.
- `@talajs/usdc` builds its chain client on first use, not for every request.

No configuration changes and no migration.
