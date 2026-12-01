# Design: staff profiles, time clock and scheduling

Status: **draft, awaiting review** (2026-11-30). Nothing here is implemented yet.

## 1. Goal and scope

Track who works when and for how long, from the same register that sells. Tala's job ends at **approved hours, exported cleanly**. Payroll, tax and social-security deductions, country-specific overtime, tip pooling, and geofencing or photos at clock-in stay out. The docs present the CSV export and the events as the hand-off.

Two phases, each a minor release with its own branch:
- **Phase 1:** staff profiles and the time clock.
- **Phase 2:** scheduling.

## 2. What exists, and what changes

0.2.0 put register PINs on **memberships**:
- `membership.pin_digest`, unique **per store**;
- a per-register lockout after 5 wrong PINs (15 minutes);
- online `POST /sync/pin`;
- a `staff` sync entity carrying `pinDigest` for offline checks;
- `actorMembershipId` on sync mutations, for attribution.

The brief puts PINs on **staff profiles** instead, unique **per business**, because a barista needs a PIN without having a sign-in. So phase 1 **moves** PINs:

| Today | Phase 1 |
|---|---|
| `membership.pin_digest`, unique per store | `staff_profile.pin_digest`, unique per business |
| Salt: `sha256(membershipId:pin)` | Salt: `sha256(staffProfileId:pin)` (same scheme, new id) |
| Sync entity `staff` = memberships | Sync entity `staff` = staff profiles (`id` is the staff profile id) |
| `actorMembershipId` on mutations | `actorStaffId` (`actorMembershipId` still accepted for one release, mapped through the link) |
| PIN set under Your account | Same place for linked staff; managers set or reset any PIN on the Staff page |
| Per-register lockout, `/sync/pin` | Unchanged, now answering with the staff profile |

**Migration `0006`:**
1. Create a staff profile for every active member that has a PIN, linked to that member, and move the PIN. The digest is recomputed lazily: the old salt used the membership id, so the PIN must be set again. Existing PINs therefore stop working once, and the admin asks those people to set a new one.
2. Recompute uniqueness per business. Store-scoped duplicates, now clashing, get flagged for a manager.

This is a breaking change to the sync protocol (the `staff` entity's ids). In 0.x, a minor release allows it, and the changeset says so.

## 3. Model

- **User:** a sign-in identity. Unchanged.
- **Member:** a role in a business. Unchanged; still decides permissions.
- **Staff profile (new),** `tala.staff_profile`:
  - display name;
  - `store_ids` (one or more);
  - optional `membership_id` (at most one profile per member);
  - `pin_digest` and `pin_set_at`;
  - optional pay rate: `pay_rate_minor` per hour, plus `currency`;
  - `archived_at`.
- **Clock event (new, append-only),** `tala.clock_event`:
  - id: a client UUID, which is the dedupe key;
  - staff profile, store, terminal (nullable for the admin's web register);
  - `kind`: `CLOCK_IN`, `BREAK_START`, `BREAK_END` or `CLOCK_OUT`;
  - `at`: the device timestamp, stored in UTC;
  - `recorded_at`: server time;
  - `source`: `REGISTER`, `WEB` or `CORRECTION`;
  - for corrections, `corrects` (the event it amends or voids), `voided`, `changed_by` and `reason`.

  Rows are never updated or deleted. A correction is a new event that supersedes or voids an earlier one.
- **Shift (derived),** `tala.shift`:
  - built from the effective events of one person: the latest corrections win, voided events drop out;
  - start, end (nullable while open), breaks, worked minutes;
  - **business day**, the store's local date the shift started on, adjusted for its day cut-off (§4);
  - `flags`, and the timecard it belongs to.

  Shifts are **rebuilt** for that person whenever an event or correction arrives. They're deterministic from the events, so the derived table can always be recomputed.
- **Timecard,** `tala.timecard`: one per staff profile per pay period. Status `OPEN`, `APPROVED` or `REOPENED`, with `approved_by`/`approved_at`. Approved timecards refuse new events and corrections in their range until reopened.
- **Tenant settings:**
  - `pay_period`: `WEEKLY`, `BIWEEKLY` or `SEMI_MONTHLY`, with an anchor date;
  - `max_shift_hours`: default 16;
  - `managers_see_pay`: default off.
- **Store setting:** `day_cutoff`, the local time a business day ends. Default `04:00`, so a bar's 22:00–02:00 shift belongs to the evening it started.

## 4. Time and grouping

All instants are stored in UTC. Display and grouping use the store's time zone:
- a shift's **business day** is the local date of its start, minus one day if it starts before `day_cutoff`;
- pay periods are ranges of business days.

**Flags:**
- `OPEN_PAST_DAY_END`: still open after the business day's cut-off;
- `TOO_LONG`: longer than `max_shift_hours`;
- `OVERLAP`: overlaps another shift of the same person;
- `OUT_WITHOUT_IN`: a clock-out with no open shift;
- `BREAK_OPEN`: a break started but not ended.

Flagged shifts appear on the timecards page with a fix action.

## 5. Clocking in and out

- **Register, online or offline:**
  - Terminals record clock events locally, with the client UUID, the terminal and the device time.
  - They sync through the existing push, as a new mutation type `clock.event`. The server deduplicates by UUID, as for every mutation.
  - The PIN check is online (`/sync/pin`, with the per-register lockout), or offline against the `staff` entity's digest. Offline, a PIN only attributes; see the sync protocol.
- **Admin web register:**
  - A **Clock in/out** button is always visible in the register header: PIN pad, then "Clock in / Start break / End break / Clock out".
  - The web register posts the event directly (`POST /clock-events`, with a client UUID). It checks the PIN online, with a per-business lockout for the web, since there's no terminal.
- **After punching:** clock-in shows the open shift; clock-out shows its total.
- **Sales attribution:** orders and lines gain an optional `staff_profile_id`, from the person currently clocked in on that register. Sales still work without one; they just aren't attributed. Reports then cover sales and tips per shift.

## 6. Corrections, approval, export

- **Corrections** (MANAGER+):
  - add a missing clock-out, adjust a time, void a mistaken punch, or add a whole shift;
  - each one is a `CORRECTION` event with the before and after, who made it, and why, plus an audit-log entry and a `timecard.corrected` event;
  - the original punches stay visible, struck through when superseded.
- **Approval** (MANAGER+): approve each timecard or a whole period, which emits `timecard.approved`. **Reopen** is explicit and audited.
- **Export** (MANAGER+):
  - approved timecards for a period as CSV: one row per shift, plus a summary row per person;
  - pay rate and gross pay columns only for OWNER, or for MANAGER when `managers_see_pay` is on;
  - the docs present this as the hand-off to payroll.

## 7. Roles

| | STAFF (linked) | MANAGER | OWNER |
|---|---|---|---|
| Own hours ("My hours") | yes | yes | yes |
| Everyone's hours, corrections, approval, export | no | yes, in their stores | yes |
| Staff profiles (create, link, archive, reset PIN) | no | yes, in their stores | yes |
| Pay rates and gross pay | no | only with `managers_see_pay` | yes |

Responses omit pay fields for callers who can't see them; they aren't merely blanked. Hours are scoped to the manager's stores.

## 8. Events, MCP

- **Events:** `shift.started`, `shift.ended`, `timecard.corrected`, `timecard.approved` (and `timecard.reopened`), through the outbox.
- **MCP read tools:**
  - `who_is_working`: now or at a time, per store;
  - `list_shifts`: a person or store over a date range;
  - `hours_summary`: per person per period, with flags and, for those allowed, pay.
- **MCP write:** `propose_timecard_correction` (MANAGER), through the proposal flow: diff, confirm, apply.

## 9. Phase 2 sketch (designed in detail later)

- **Schedule:** `scheduled_shift` rows per store and week, in `DRAFT` or `PUBLISHED`; open shifts have no person. Includes copying last week and templates.
- **Publishing:** emails linked staff. Changes to a published shift email the affected people.
- **Availability and time off:**
  - availability is a weekly recurring pattern;
  - time-off requests can be approved or declined;
  - the editor warns, without blocking, about scheduling outside availability, on approved time off, or twice at once.
- **Swaps:** offer, take, then manager approval.
- **Scheduled vs worked:** late, early, missed and unscheduled shifts, compared by matching shifts on the same business day and person.
- **Labour cost:** for OWNER, or MANAGER with the grant, next to sales by day.
- **MCP:** `get_schedule`, `propose_schedule` (one proposal containing the whole week, applied atomically) and `propose_shift_change`.

## 10. Plan of work, phase 1

1. **Migration `0006`:**
   - the staff profile, clock event, shift and timecard tables;
   - the tenant and store settings;
   - order and line `staff_profile_id`;
   - moving PINs off memberships.
2. **Contracts and API:**
   - staff profiles and PINs;
   - clock events (web and the sync mutation), shift rebuilding, flags;
   - corrections, timecards and approval, the CSV export;
   - "My hours", role filtering, the events.
3. **Sync:** the `staff` entity switches to staff profiles, plus `clock.event` and `actorStaffId`. Update `docs/sync-protocol.md`.
4. **Admin:**
   - the Staff page;
   - Timecards, by period, with flags, fix, approve, reopen and export;
   - My hours;
   - the register's Clock in/out with a PIN pad;
   - settings: pay period, cut-off, max shift, managers see pay.
5. **MCP:** the three read tools and `propose_timecard_correction`.
6. **Tests** (the brief's list, in workerd); docs; minor changeset.

## 11. Open questions

1. **PIN migration:** existing PINs move from memberships to staff profiles and must be **set again** once, because the salt changes. Alternatively I could keep the old digests working under a transitional rule, but that adds complexity. I recommend a reset; there's at most one café using it today. OK?
2. **Uniqueness:** the brief says per **business**, versus today's per store. With 4-digit PINs, that caps a business at a few thousand staff, which is fine, but people across stores can no longer share a PIN. OK?
3. **Business-day cut-off:** a store setting, default 04:00 local, so a bar's late shift counts for the evening it started. OK?
4. **Web register PIN lockout:** the admin's web register has no terminal. I'd lock PIN entry per signed-in session, 5 wrong PINs then 15 minutes, logged. OK?
5. **Approval:** per person per period (a timecard), with "approve all" for the period? Or only the whole period at once?
6. **Pay rate history:** a rate change applies to shifts **from that business day on**. That keeps old gross pay right, and needs a small rate history table. Recommend yes. Or simply use the current rate?
7. **Release:** 0.3.0 (payments) isn't on npm yet. Release phase 1 as its own minor afterwards (0.4.0), or merge it before the version PR so both go out as 0.3.0?
