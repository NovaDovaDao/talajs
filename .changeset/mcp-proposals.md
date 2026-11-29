---
"@talajs/contracts": patch
"@talajs/db": patch
"@talajs/api": patch
"@talajs/auth": patch
"@talajs/mcp": patch
"@talajs/admin": patch
---

Assistants can propose changes, applied only once a person confirms.

- `@talajs/mcp`: write tools `propose_stock_adjustment` (staff), `propose_item_change`, `propose_modifier_group_change` and `propose_category_change` (managers), plus `get_proposal`, `apply_proposal` and `discard_proposal`. Each proposal is one change with a before/after diff. Applying checks the person, the 15-minute expiry, their current role, and that the target hasn't changed since. It's idempotent.
- `@talajs/api`: `/v1/tenants/{id}/proposals` (create, list, get, approve, apply, discard), with every step in the audit log. Tenants gain `writeApproval` (`CHAT` or `ADMIN`): with `ADMIN`, a proposal applies only after its author approves it in the admin, which a connected app can never do. Managers can now read the audit log.
- `@talajs/admin`: Assistant changes (your proposals, the approve page, and the owner's approval setting) and Activity (the audit log, for managers and owners).
- `@talajs/db`: migration `0004_proposals`: run `tala-db migrate`. `tala-db migrate` now warns when the database's sessions aren't in UTC. Prisma's Postgres adapters store timestamps shifted by the offset otherwise; see the `@talajs/db` README.
