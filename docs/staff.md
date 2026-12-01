# Staff and the time clock

Tala tracks who works when, from the same register that sells: staff profiles, PINs, clocking in and out (also offline), timecards a manager checks and approves, and a CSV export for payroll. Design and decisions: [`docs/design/staff.md`](design/staff.md). Scheduling comes in a later release.

**Where Tala stops:** at approved hours, exported cleanly. Payroll, tax and social-security deductions, country-specific overtime rules, tip pooling, and geofencing or photos at clock-in are not part of Tala. Hand them off as described in "Hand-offs" below.

## For the deployment

Nothing to configure. Run `tala-db migrate`: migration `0006` adds staff profiles, clock events, shifts and timecards.

**Upgrading from 0.3 or earlier:** register PINs moved from team members to staff profiles.
- The migration creates a staff profile for every team member who had a PIN, linked to them, at the same stores.
- **Those PINs stop working once.** The PIN's digest is salted with the new profile id, so people set their PIN again (Your account), or a manager sets it on the Staff page.
- Paired registers: the sync feed's `staff` entity ids are now staff profile ids, and mutations use `actorStaffId`. See [`docs/sync-protocol.md`](sync-protocol.md) §6.

## For a business (in the admin)

**Staff** (managers and owners):
- Add the people who work shifts, at one or more stores. They don't need to sign in: a PIN is enough.
- Link someone to a team member, so they see their own hours (**My hours**) and can change their own PIN.
- Set or reset PINs. A PIN is unique within the business.
- Owners set **pay rates** per hour. A new rate applies from the day you choose; earlier shifts keep the old rate.
- Owners also set the **pay period** (weekly, every two weeks, or twice a month, with the day a period starts), the **longest shift** before it's flagged (16 hours by default), and whether **managers see pay** (off by default).

**Register:** **Clock in/out** is in the register's header. Enter a PIN, then Clock in, Start break, End break or Clock out. The last person to clock in on that browser's register is "on register": the sales rung up there are attributed to them. After 5 wrong PINs, PIN entry locks for 15 minutes.

**Stores:** each store has a **business day end** (04:00 by default). A shift belongs to the day it started on, so a 22:00 to 02:00 bar shift counts on the evening.

**Timecards** (managers and owners), by pay period:
- each person's shifts, breaks and hours, and gross pay for those allowed to see it;
- **flags** to check: still open after the day ended, longer than the longest shift, overlapping shifts, a clock-out without a clock-in, a break never ended;
- **fix** a punch: change its time, remove it, or add a missing one, with a reason. Corrections never overwrite: the original stays, struck through, and the change is in the activity log;
- **approve** one person or everyone who worked. Approved hours are locked; **reopen** one (with a reason, logged) to correct it again;
- **export CSV** of the approved hours.

**Roles:**

| | Staff (linked) | Manager | Owner |
|---|---|---|---|
| Their own hours | yes | yes | yes |
| Everyone's hours, fixes, approval, export | no | in their stores | yes |
| Staff profiles and PINs | no | in their stores | yes |
| Pay rates and gross pay | no | only if the owner allows | yes |

## Hand-offs

**Payroll:** the export is one row per shift and one total row per person:

```
type,staff_id,staff_name,store,business_day,start_local,end_local,break_minutes,worked_hours,rate_per_hour,currency,gross
shift,0192…,Ana,Main,2026-11-28,2026-11-28 20:00,2026-11-28 23:30,0,3.50,3.50,USD,12.25
total,0192…,Ana,,2026-11-23..2026-11-29,,,0,3.50,,USD,12.25
```

- Times are local to the store. `worked_hours` excludes breaks.
- `rate_per_hour`, `currency` and `gross` appear only for people allowed to see pay. Gross is hours times the rate in effect on each shift's day, before any deduction, overtime or tip.
- Only approved timecards are exported.

Import it into your payroll tool or spreadsheet, which applies deductions, overtime and local rules.

**Events**, through the outbox and your queue consumer: `shift.started`, `shift.ended`, `timecard.corrected`, `timecard.approved` and `timecard.reopened`. Use them to sync hours elsewhere as they happen.

**Tips:** orders carry the attributed `staffProfileId`, so tips per person or per shift can be computed from orders. Pooling rules are yours.

**Location checks:** not built in. If you need them, check the register's network or device before it sends punches.

## From Claude (MCP)

With `@talajs/mcp`:
- `who_is_working` (managers): who's clocked in now or at a time, and who's on a break;
- `list_shifts`: shifts over a date range, for a person or a store;
- `hours_summary`: hours per person for a pay period, with flags and, for those allowed, gross pay;
- `propose_timecard_correction` (managers): prepare a fix, which the person confirms before it applies.

Staff see only their own hours there too.
