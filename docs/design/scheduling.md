# Design: scheduling (staff, phase 2)

Status: **draft for review** (2026-12-01). Phase 1 (staff profiles and the time clock, 0.4.0) is in [`staff.md`](staff.md); this replaces its §9 sketch.

## 1. Goal and scope

Managers plan who works when, staff see their shifts and say when they can't work, and the timecards compare the plan with what happened. As in phase 1, Tala stops at hours: no payroll, no country rules about rest breaks or minimum notice. Those stay with the business (the events and exports are the hand-off).

In scope, from the brief:
- a weekly schedule per store, with open shifts, role labels and notes; copying last week; templates;
- publishing with email notifications, including for changes after publishing;
- recurring availability and time-off requests, with warnings (never blocks) in the editor;
- shift swaps with manager approval;
- scheduled versus worked on the timecards;
- scheduled labour cost next to sales, for those who can see pay;
- MCP: `get_schedule`, `propose_schedule` (a whole week, applied atomically), `propose_shift_change`.

## 2. Model

All times are stored in UTC and shown in the store's time zone. A scheduled shift belongs to a **business day**, the same way a worked shift does (store cut-off, §4 of the phase 1 design), so a 22:00–02:00 shift sits on the evening it starts.

- **Schedule week,** `tala.schedule_week`: one per store and week.
  - `week_start` (a local date), `version` (bumped on every draft change, used as the guard for proposals);
  - `published_at`, `published_by`; whether there are unpublished changes is derived (§3).
- **Scheduled shift,** `tala.scheduled_shift`: belongs to a week.
  - the **draft** fields: `staff_profile_id` (null means an open shift), `start_at`, `end_at`, `business_day`, `role_label` (free text, e.g. "bar"), `note`, `deleted_at` (deleted in the draft);
  - the **published** fields: a `published` JSON snapshot of the same fields as they were at the last publish, or null if never published.
  - Staff only ever see the published snapshot. Managers edit the draft.
- **Template,** `tala.schedule_template`: a name, a store and a list of shifts as weekday, local start and end time, optional person, role label and note. Applying one adds its shifts to a week's draft.
- **Availability,** `tala.availability`: per staff profile, weekly windows of `weekday`, `start`, `end` (local time) when the person **can** work. A person with no windows has said nothing, so there are no availability warnings for them.
- **Time off,** `tala.time_off`: staff profile, `starts_on` and `ends_on` (local dates, whole days), optional reason, `status` (`PENDING`, `APPROVED`, `DECLINED`, `CANCELED`), and who decided and when.
- **Swap request,** `tala.shift_swap`: a published shift offered by its person; `taken_by` (a staff profile); `status` (`OFFERED`, `TAKEN`, `APPROVED`, `DECLINED`, `CANCELED`). Picking up an open shift is the same request without an offerer.
- **Tenant settings:** `week_starts_on` (0–6, default 1, Monday) and `late_grace_minutes` (default 5).

## 3. Drafts and publishing

- A week starts as a draft. Managers add, move, assign and delete shifts freely; nothing is sent.
- **Publish** copies every shift's draft into its published snapshot, removes shifts deleted in the draft, stamps the week, and emits `schedule.published` with what changed **per person**.
- After publishing, edits go back to being draft changes: the week shows "3 unpublished changes", and staff keep seeing the published version. **Publish changes** sends only the people affected: added, removed, moved or reassigned shifts. This is how a manager can fix several things without five emails.
- Approved swaps and open-shift pickups are the exception: they apply to both the draft and the published snapshot at once, since they're already agreed.
- **Emails** are sent by the queue consumer from the event (at least once, keyed on the event id), like receipts: `createTalaConsumer({ schedule: { mailer, url } })`. Only linked staff with an email get one. Unlinked staff see their shifts at the register (§7).

## 4. Warnings

Computed when a week is read, per shift, and shown in the editor. They never block saving or publishing:
- `OUTSIDE_AVAILABILITY`: the shift isn't inside one of the person's windows for that weekday (only if they've set any);
- `TIME_OFF`: it falls on a day of approved time off (pending requests show as a softer `TIME_OFF_PENDING`);
- `DOUBLE_BOOKED`: it overlaps another shift of the same person, in any store;
- `NOT_AT_STORE`: the person doesn't work at this store, or is archived.

## 5. Swaps

1. The person on a published shift offers it (optionally to one named colleague).
2. Someone eligible takes it: a linked, active staff profile at that store. Taking shows the same warnings as the editor, for the taker.
3. A manager approves or declines. On approval the shift is reassigned in both draft and published, both people are emailed, and `shift.swapped` is emitted.

The offerer can cancel until a manager decides. Open shifts work the same way, starting at step 2.

## 6. Scheduled versus worked

Per person and business day, each worked shift is matched to the scheduled shift it overlaps most (published version only). Then:
- **late:** clocked in more than `late_grace_minutes` after the scheduled start;
- **left early:** clocked out more than the grace before the scheduled end;
- **missed:** a scheduled shift that has ended with no worked shift matched to it;
- **unscheduled:** a worked shift with no scheduled shift.

The timecards page shows these per shift, and the period summary adds scheduled hours next to worked hours. They're information, not flags to fix: a late arrival needs no correction.

## 7. Where people see it

- **Admin, Schedule** (managers): a week grid per store, with people as rows plus an "Open shifts" row, and days as columns. Add, drag-free editing (click a cell, edit in a dialog), copy last week, apply or save a template, warnings on each shift, unpublished-change count, Publish. A labour cost row for those who can see pay (§8). Time-off and swap requests waiting for a decision show as a count on the page, with approve and decline.
- **Admin, My schedule** (linked staff): published shifts for this week and next, open shifts to pick up, offer a shift, availability, and time-off requests.
- **Register:** the clock-in confirmation says the scheduled shift ("Scheduled 08:00–16:00"), or "not scheduled today". The paired-register sync feed doesn't carry the schedule in this phase.

## 8. Labour cost

For OWNER, and MANAGER with `managers_see_pay`:
- scheduled cost per day and per week: hours times the rate in effect that day (the phase 1 rate history), for assigned shifts. Open shifts are counted in hours but not cost, and the count is shown;
- next to it, net sales for the same business days from the sales report, and cost as a share of sales, once there are sales for those days (past weeks, or the same weekday's average over the last four weeks for future ones, labelled as such).

## 9. API, events, MCP

- **REST:** `GET/POST/PATCH/DELETE …/schedule/shifts`, `GET …/schedule?storeId&week` (shifts, warnings, labour cost when allowed, unpublished count), `POST …/schedule/publish`, `POST …/schedule/copy`, templates, `…/availability`, `…/time-off` (+ approve, decline, cancel), `…/swaps` (+ take, approve, decline, cancel). The sales report gains `groupBy: hour` (hour of day in the store's time zone), which `propose_schedule` needs.
- **Events:** `schedule.published`, `shift.swapped`, `time_off.requested`, `time_off.decided`.
- **MCP:**
  - `get_schedule`: a store's week, published or draft (managers), with warnings, availability and approved time off;
  - `sales_summary` gains `groupBy: hour`, so a model can see busy hours;
  - `propose_schedule` (MANAGER): the whole week as one proposal that **replaces the week's draft**, guarded by the week's `version`, applied in one transaction. The diff lists shifts added, removed and changed, and the warnings. It never publishes;
  - `propose_shift_change` (MANAGER): add, change, assign or remove one draft shift.
  - Publishing stays in the admin.

## 10. Plan of work

1. Migration `0007`: the tables and settings above.
2. API: weeks, shifts, publish, copy, templates, warnings; availability and time off; swaps; scheduled versus worked in timecards; labour cost; `groupBy: hour`; events; the consumer's schedule emails.
3. MCP: the three tools, and `groupBy: hour`.
4. Admin: Schedule, My schedule, requests, timecard comparison, the register's clock-in line, settings.
5. Tests (the brief's list: publishing hides drafts and notifies; warnings fire; swaps need approval; scheduled versus worked; `propose_schedule` applies atomically), docs, a minor changeset.

## 11. Decisions to make

1. **Publishing changes:** after publishing, edits are unpublished changes until "Publish changes", which emails only the affected people (recommended), rather than going live at once with an email per edit.
2. **Templates:** named week templates applied into a draft, plus "copy last week" (recommended). No automatically repeating shifts.
3. **Availability:** windows when someone **can** work; no windows means no warnings. Staff set their own, managers can set anyone's (for people who don't sign in).
4. **Time off:** whole days only. The requester is emailed the decision. Managers aren't emailed about new requests; they see a count in the admin. Managers can enter approved time off for anyone.
5. **Swaps:** include them in this release, with open-shift pickup through the same flow and manager approval for both.
6. **Late and early:** a 5-minute grace by default, as a business setting.
7. **`propose_schedule`** replaces the week's draft rather than adding to it.
8. **Release:** 0.5.0, on `feat/scheduling`.
