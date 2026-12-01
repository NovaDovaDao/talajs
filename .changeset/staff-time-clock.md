---
"@talajs/contracts": minor
"@talajs/db": minor
"@talajs/api": minor
"@talajs/mcp": minor
"@talajs/admin": minor
---

Staff profiles and a time clock.

- **Staff profiles:** people who work shifts, at one or more stores, with an optional link to a team member, a register PIN (unique per business) and, for owners, pay rates with history.
- **Time clock:** clock in and out, and breaks, at the admin's register (`POST /clock`) and at paired registers through sync (`clock.event`), offline included; retries never double. Shifts belong to the store's business day (new store setting `dayCutoffMinutes`, 04:00 by default) and are flagged when something looks wrong.
- **Timecards:** by pay period (weekly, biweekly or semi-monthly). Managers fix punches as new correction events (originals stay, audited), approve per person or everyone, and reopen with a reason. Approved hours export as CSV, with pay columns for owners (and managers if allowed). New events: `shift.started`, `shift.ended`, `timecard.corrected`, `timecard.approved`, `timecard.reopened`.
- **Sales attribution:** orders carry an optional `staffProfileId`, from the person clocked in on the register.
- **MCP:** `who_is_working`, `list_shifts`, `hours_summary` and `propose_timecard_correction`.
- **Admin:** Staff, Timecards, My hours, and Clock in/out on the register.

**Breaking changes** (run `tala-db migrate` for migration `0006`):
- Register PINs moved from memberships to staff profiles. The migration creates a linked profile for each member who had a PIN, but **those PINs must be set again** (the digest's salt changed).
- `PUT/DELETE /memberships/{id}/pin` are removed; use `PUT/DELETE /staff/{id}/pin`.
- Sync: the `staff` entity's `id` is now the staff profile id, and `/sync/pin` returns it. Mutations should send `actorStaffId`; `actorMembershipId` is still accepted for one release.
