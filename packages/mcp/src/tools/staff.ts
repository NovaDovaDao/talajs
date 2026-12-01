import type { Shift, Timecards, WhoIsWorking } from '@talajs/contracts'
import { z } from 'zod'
import { localTime, money } from './format.js'
import { defineTool, READ, type ToolContext, WRITE } from './types.js'
import { CONFIRM, propose } from './write.js'

const Id = z.uuid()
const LocalDate = z.iso.date().describe("A business day in the store's time zone, YYYY-MM-DD")

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100
const tzOf = (ctx: ToolContext, storeId: string) =>
  ctx.stores.find((s) => s.id === storeId)?.timezone ?? 'UTC'

function shiftOut(ctx: ToolContext, s: Shift & { staffName?: string }) {
  const tz = tzOf(ctx, s.storeId)
  return {
    shiftId: s.id,
    ...(s.staffName === undefined ? {} : { staff: s.staffName }),
    staffProfileId: s.staffProfileId,
    storeId: s.storeId,
    businessDay: s.businessDay,
    start: localTime(s.startAt, tz),
    end: localTime(s.endAt, tz),
    open: s.endAt === null,
    breakMinutes: s.breakMinutes,
    workedHours: hours(s.workedMinutes),
    flags: s.flags,
  }
}

const FLAGS =
  'Flags: OPEN_PAST_DAY_END (still open after the business day ended, likely a forgotten clock-out), TOO_LONG (longer than the maximum shift), OVERLAP, OUT_WITHOUT_IN, BREAK_OPEN.'

export const staffTools = [
  defineTool({
    name: 'who_is_working',
    title: 'Who is working',
    description:
      'Who is clocked in now, or at a given time, per store, and whether they are on a break.',
    scope: READ,
    role: 'MANAGER',
    readOnly: true,
    input: z.object({
      storeId: Id.optional(),
      at: z.iso.datetime({ offset: true }).optional().describe('An instant; default now'),
    }),
    async run(ctx, input) {
      const r = await ctx.get<WhoIsWorking>('/clock/working', input)
      return {
        working: r.working.map((w) => ({
          staff: w.staff.displayName,
          staffProfileId: w.staff.id,
          storeId: w.storeId,
          since: localTime(w.since, tzOf(ctx, w.storeId)),
          onBreak: w.onBreak,
        })),
      }
    },
  }),

  defineTool({
    name: 'list_shifts',
    title: 'List shifts',
    description: `Worked shifts between two business days (at most 62 days), for one person or one store. Staff see only their own. A shift belongs to the business day it started on, so a bar's 22:00 to 02:00 shift counts on the evening. ${FLAGS}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      from: LocalDate,
      to: LocalDate,
      staffProfileId: Id.optional(),
      storeId: Id.optional(),
    }),
    async run(ctx, input) {
      const r = await ctx.get<{ data: (Shift & { staffName: string })[] }>('/shifts', input)
      return { shifts: r.data.map((s) => shiftOut(ctx, s)) }
    },
  }),

  defineTool({
    name: 'hours_summary',
    title: 'Hours summary',
    description: `Hours per person for the pay period containing a date: worked and break hours, shift count, flagged shifts, approval status and, only for people allowed to see pay, gross pay. Staff see only their own. With staffProfileId, also lists each shift and the punches with their ids, which propose_timecard_correction needs. ${FLAGS}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      date: LocalDate.optional().describe('Any day in the pay period; default today'),
      staffProfileId: Id.optional(),
      storeId: Id.optional(),
    }),
    async run(ctx, input) {
      const r = await ctx.get<Timecards>('/timecards', input)
      const detail = input.staffProfileId !== undefined
      return {
        payPeriod: r.payPeriod,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        people: r.timecards.map((c) => ({
          staff: c.staff.displayName,
          staffProfileId: c.staff.id,
          status: c.status,
          workedHours: hours(c.workedMinutes),
          breakHours: hours(c.breakMinutes),
          shifts: c.shifts.length,
          flaggedShifts: c.flags,
          ...(c.pay ? { grossPay: money(c.pay.grossMinor, c.pay.currency) } : {}),
          ...(detail
            ? {
                shiftDetail: c.shifts.map((s) => shiftOut(ctx, s)),
                punches: c.events
                  .filter((e) => !e.superseded && !e.voids)
                  .map((e) => ({
                    eventId: e.id,
                    kind: e.kind,
                    at: localTime(e.at, tzOf(ctx, e.storeId)),
                    storeId: e.storeId,
                    source: e.source,
                  })),
              }
            : {}),
        })),
      }
    },
  }),

  defineTool({
    name: 'propose_timecard_correction',
    title: 'Propose a timecard correction',
    description: `Prepare one correction to someone's punches: "add" a missing punch (e.g. a forgotten clock-out), "adjust" a punch to another time, or "void" a mistaken punch. Get punch ids from hours_summary with staffProfileId. Times are instants with an offset, e.g. 2026-12-14T18:00:00-06:00, in the store's time zone. The original punch stays visible; approved timecards must be reopened in Tala first. Always give a reason. ${CONFIRM}`,
    scope: WRITE,
    role: 'MANAGER',
    readOnly: false,
    input: z.object({
      action: z.enum(['add', 'adjust', 'void']),
      eventId: Id.optional().describe('The punch to adjust or void'),
      staffProfileId: Id.optional().describe('For add: whose punch'),
      storeId: Id.optional().describe('For add: where'),
      kind: z.enum(['CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT']).optional(),
      at: z.iso.datetime({ offset: true }).optional().describe('For add and adjust: the time'),
      reason: z.string().min(1).max(500),
    }),
    async run(ctx, { action, eventId, staffProfileId, storeId, kind, at, reason }) {
      const correction =
        action === 'add'
          ? {
              action,
              staffProfileId,
              storeId: storeId ?? (ctx.stores.length === 1 ? ctx.stores[0]?.id : undefined),
              kind,
              at: at && new Date(at).toISOString(),
              reason,
            }
          : action === 'adjust'
            ? { action, eventId, at: at && new Date(at).toISOString(), reason }
            : { action, eventId, reason }
      const tz = tzOf(ctx, storeId ?? ctx.stores[0]?.id ?? '')
      const local = (v: unknown) => (typeof v === 'string' ? localTime(v, tz) : v)
      const p = await propose(ctx, { operation: 'timecard.correct', correction })
      return {
        ...p,
        changes: p.changes.map((c) => ({ ...c, before: local(c.before), after: local(c.after) })),
      }
    },
  }),
]
