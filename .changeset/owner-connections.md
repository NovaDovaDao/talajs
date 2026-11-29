---
"@talajs/contracts": patch
"@talajs/db": patch
"@talajs/api": patch
"@talajs/auth": patch
"@talajs/mcp": patch
"@talajs/admin": patch
---

Owners can see and disconnect every app connected to their business.

- `@talajs/api`: `GET /v1/tenants/{id}/connections` and `DELETE /v1/tenants/{id}/connections/{id}` (owners only). They list who connected each app (Claude and other MCP clients), its scopes and when it was last used, and disconnect one at once, without removing the person from the team.
- `@talajs/auth`: connecting and disconnecting an app are recorded in the business's audit log (`connection.created`, `connection.revoked`).
- `@talajs/admin`: Connected apps on the Team page for owners; connection entries in Activity.
