import type {
  ApproveTimecards,
  CorrectTimecard,
  PeriodQuery,
  ReopenTimecard,
  Timecard,
  Timecards,
} from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import { forbidden, HttpError, notFound } from '../errors.js'
import { emit } from '../events/publish.js'
import { businessDayOf, payPeriodOf, today } from '../lib/business-day.js'
import type { TenantContext } from '../types.js'
import { canAccessStore } from './access.js'
import { audit } from './audit.js'
import { assertManager, canSeePay, myStaffProfile, payRateHistory } from './staff.js'
import { assertUnlocked, rebuildShifts, storeInfo, withLiveFlags } from './timeclock.js'

const day = (d: Date) => d.toISOString().slice(0, 10)
const asDate = (s: string) => new Date(`${s}T00:00:00Z`)

async function settings(ctx: TenantContext) {
  const tenant = await ctx.db.tenant.findFirst({
    select: { payPeriod: true, payPeriodAnchor: true, maxShiftHours: true, defaultCurrency: true },
  })
  if (!tenant) throw notFound('Tenant')
  return { ...tenant, anchor: day(tenant.payPeriodAnchor) }
}

/** The pay period containing `date` (default: today, in the first store's time zone). */
async function periodFor(ctx: TenantContext, date: string | undefined) {
  const s = await settings(ctx)
  let d = date
  if (!d) {
    const store = await ctx.db.store.findFirst({
      where: { archivedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { timezone: true, dayCutoffMinutes: true },
    })
    d = today(store?.timezone ?? 'UTC', store?.dayCutoffMinutes ?? 240)
  }
  return { settings: s, ...payPeriodOf(d, s.payPeriod, s.anchor) }
}

/**
 * Whose timecards the caller may see: a manager, everyone in their stores; anyone else, only
 * their own (through a linked staff profile).
 */
async function visibleStaff(ctx: TenantContext, only?: string) {
  const manager = ctx.role === 'OWNER' || ctx.role === 'MANAGER'
  if (!manager) {
    const mine = await myStaffProfile(ctx)
    if (!mine || (only && only !== mine.id)) return []
    return [{ id: mine.id, displayName: mine.displayName, storeIds: mine.storeIds }]
  }
  const rows = await ctx.db.staffProfile.findMany({
    where: only ? { id: only } : {},
    select: { id: true, displayName: true, storeIds: true, archivedAt: true },
    orderBy: { displayName: 'asc' },
  })
  return rows.filter(
    (r) => ctx.storeIds.length === 0 || r.storeIds.some((s) => ctx.storeIds.includes(s)),
  )
}

export async function listTimecards(ctx: TenantContext, query: PeriodQuery): Promise<Timecards> {
  const { settings: s, start, end } = await periodFor(ctx, query.date)
  const people = await visibleStaff(ctx, query.staffProfileId)
  const ids = people.map((p) => p.id)
  const [shifts, events, cards, stores] = await Promise.all([
    ctx.db.shift.findMany({
      where: {
        staffProfileId: { in: ids },
        businessDay: { gte: asDate(start), lte: asDate(end) },
        ...(query.storeId ? { storeId: query.storeId } : {}),
      },
      orderBy: { startAt: 'asc' },
    }),
    ctx.db.clockEvent.findMany({
      where: {
        staffProfileId: { in: ids },
        at: {
          gte: new Date(Date.parse(start) - 86_400_000),
          lt: new Date(Date.parse(end) + 3 * 86_400_000),
        },
      },
      orderBy: { at: 'asc' },
    }),
    ctx.db.timecard.findMany({
      where: { staffProfileId: { in: ids }, periodStart: asDate(start) },
    }),
    ctx.db.store.findMany({ select: { id: true, timezone: true, dayCutoffMinutes: true } }),
  ])
  const storeById = new Map(stores.map((st) => [st.id, st]))
  const pay = await canSeePay(ctx)
  const rates = pay ? await payRateHistory(ctx, ids) : null
  const superseded = new Set(events.flatMap((e) => (e.correctsId ? [e.correctsId] : [])))

  const timecards: Timecard[] = people.map((person) => {
    const own = shifts
      .filter((sh) => sh.staffProfileId === person.id)
      .filter((sh) => canAccessStore(ctx, sh.storeId) || ctx.role === 'STAFF')
      .map((sh) => {
        const st = storeById.get(sh.storeId) ?? { timezone: 'UTC', dayCutoffMinutes: 240 }
        return withLiveFlags(sh, st, s.maxShiftHours)
      })
    const card = cards.find((c) => c.staffProfileId === person.id)
    const worked = own.reduce((sum, sh) => sum + sh.workedMinutes, 0)
    let gross: { grossMinor: number; currency: string } | null = null
    if (rates) {
      const history = rates.get(person.id) ?? []
      let minor = 0
      let currency = s.defaultCurrency
      for (const sh of own) {
        const rate = history.find((r) => r.from <= sh.businessDay)
        if (!rate) continue
        currency = rate.currency
        minor += Math.round((sh.workedMinutes * rate.rateMinor) / 60)
      }
      gross = history.length ? { grossMinor: minor, currency } : null
    }
    return {
      staff: { id: person.id, displayName: person.displayName },
      periodStart: start,
      periodEnd: end,
      status: card?.status ?? 'OPEN',
      approvedAt: card?.approvedAt?.toISOString() ?? null,
      approvedBy: card?.approvedBy ?? null,
      shifts: own.map((sh) => ({
        ...sh,
        startAt: sh.startAt.toISOString(),
        endAt: sh.endAt?.toISOString() ?? null,
      })) as Timecard['shifts'],
      events: punchesFor(
        events.filter((e) => e.staffProfileId === person.id),
        own,
      ).map((e) => ({
        ...e,
        at: e.at.toISOString(),
        recordedAt: e.recordedAt.toISOString(),
        superseded: superseded.has(e.id),
      })),
      workedMinutes: worked,
      breakMinutes: own.reduce((sum, sh) => sum + sh.breakMinutes, 0),
      flags: own.reduce((sum, sh) => sum + sh.flags.length, 0),
      ...(pay ? { pay: gross } : {}),
    }
  })
  return { payPeriod: s.payPeriod, periodStart: start, periodEnd: end, timecards }
}

/**
 * The punches behind a period's shifts: those inside a shift, and the corrections and
 * originals that replaced or were replaced by one of them, so struck-through times show too.
 */
function punchesFor<E extends { id: string; at: Date; correctsId: string | null }>(
  events: E[],
  shifts: { startAt: Date; endAt: Date | null }[],
) {
  const now = Date.now()
  const inside = (e: E) =>
    shifts.some((sh) => e.at >= sh.startAt && e.at.getTime() <= (sh.endAt?.getTime() ?? now))
  const keep = new Set(events.filter(inside).map((e) => e.id))
  const byId = new Map(events.map((e) => [e.id, e]))
  // Follow correction chains both ways until nothing new joins.
  for (let changed = true; changed; ) {
    changed = false
    for (const e of events) {
      if (!e.correctsId) continue
      const original = byId.get(e.correctsId)
      if (keep.has(e.id) && original && !keep.has(original.id)) {
        keep.add(original.id)
        changed = true
      } else if (!keep.has(e.id) && keep.has(e.correctsId)) {
        keep.add(e.id)
        changed = true
      }
    }
  }
  return events.filter((e) => keep.has(e.id))
}

/** A manager's correction: a new event; the original stays, struck through. */
export async function correctTimecard(ctx: TenantContext, input: CorrectTimecard) {
  assertManager(ctx)
  const id = uuidv7()
  let summary: Record<string, unknown>
  let staffProfileId: string
  await ctx.db.$transaction(async (tx) => {
    if (input.action === 'add') {
      if (!canAccessStore(ctx, input.storeId)) throw forbidden('No access to this store')
      const staff = await tx.staffProfile.findUnique({ where: { id: input.staffProfileId } })
      if (!staff) throw notFound('Staff profile')
      const store = await storeInfo(tx, input.storeId)
      const at = new Date(input.at)
      await assertUnlocked(tx, staff.id, businessDayOf(at, store.timezone, store.dayCutoffMinutes))
      await tx.clockEvent.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          staffProfileId: staff.id,
          storeId: input.storeId,
          terminalId: null,
          kind: input.kind,
          at,
          source: 'CORRECTION',
          actor: ctx.actor,
          reason: input.reason ?? null,
        },
      })
      staffProfileId = staff.id
      summary = { action: 'add', kind: input.kind, after: at.toISOString() }
    } else {
      const target = await tx.clockEvent.findUnique({ where: { id: input.eventId } })
      if (!target || !canAccessStore(ctx, target.storeId)) throw notFound('Clock event')
      const replaced = await tx.clockEvent.findFirst({ where: { correctsId: target.id } })
      if (replaced)
        throw new HttpError(
          409,
          'invalid_state',
          'That punch was already corrected; correct the newer one',
        )
      const store = await storeInfo(tx, target.storeId)
      await assertUnlocked(
        tx,
        target.staffProfileId,
        businessDayOf(target.at, store.timezone, store.dayCutoffMinutes),
      )
      const at = input.action === 'adjust' ? new Date(input.at) : target.at
      if (input.action === 'adjust') {
        await assertUnlocked(
          tx,
          target.staffProfileId,
          businessDayOf(at, store.timezone, store.dayCutoffMinutes),
        )
      }
      await tx.clockEvent.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          staffProfileId: target.staffProfileId,
          storeId: target.storeId,
          terminalId: null,
          kind: target.kind,
          at,
          source: 'CORRECTION',
          correctsId: target.id,
          voids: input.action === 'void',
          actor: ctx.actor,
          reason: input.reason ?? null,
        },
      })
      staffProfileId = target.staffProfileId
      summary = {
        action: input.action,
        kind: target.kind,
        eventId: target.id,
        before: target.at.toISOString(),
        after: input.action === 'void' ? null : at.toISOString(),
      }
    }
    await rebuildShifts(ctx, tx, staffProfileId)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'clock.corrected',
      subjectType: 'clock_event',
      subjectId: id,
      details: { ...summary, staffProfileId, reason: input.reason ?? null },
    })
    await emit(ctx, tx, 'timecard.corrected', null, {
      staffProfileId,
      clockEventId: id,
      ...summary,
    })
  })
  return { id }
}

export async function approveTimecards(ctx: TenantContext, input: ApproveTimecards) {
  assertManager(ctx)
  const view = await listTimecards(ctx, { date: input.date })
  const chosen = view.timecards.filter(
    (t) =>
      t.status !== 'APPROVED' &&
      // "Approve all" skips people who didn't work in the period.
      (input.staffProfileIds ? input.staffProfileIds.includes(t.staff.id) : t.shifts.length > 0),
  )
  const blocked = chosen.filter((t) => t.shifts.some((sh) => sh.endAt === null))
  if (blocked.length) {
    throw new HttpError(
      409,
      'invalid_state',
      'Close the open shifts first (add the missing clock-outs)',
      {
        staff: blocked.map((t) => t.staff.displayName),
      },
    )
  }
  await ctx.db.$transaction(async (tx) => {
    for (const t of chosen) {
      const data = {
        status: 'APPROVED' as const,
        approvedAt: new Date(),
        approvedBy: ctx.actor,
        workedMinutes: t.workedMinutes,
      }
      await tx.timecard.upsert({
        where: {
          tenantId_staffProfileId_periodStart: {
            tenantId: ctx.tenantId,
            staffProfileId: t.staff.id,
            periodStart: asDate(view.periodStart),
          },
        },
        create: {
          id: uuidv7(),
          tenantId: ctx.tenantId,
          staffProfileId: t.staff.id,
          periodStart: asDate(view.periodStart),
          periodEnd: asDate(view.periodEnd),
          ...data,
        },
        update: data,
      })
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'timecard.approved',
        subjectType: 'staff',
        subjectId: t.staff.id,
        details: {
          periodStart: view.periodStart,
          periodEnd: view.periodEnd,
          workedMinutes: t.workedMinutes,
        },
      })
      await emit(ctx, tx, 'timecard.approved', null, {
        staffProfileId: t.staff.id,
        periodStart: view.periodStart,
        periodEnd: view.periodEnd,
        workedMinutes: t.workedMinutes,
      })
    }
  })
  return listTimecards(ctx, { date: input.date })
}

export async function reopenTimecard(ctx: TenantContext, input: ReopenTimecard) {
  assertManager(ctx)
  const { start } = await periodFor(ctx, input.date)
  await ctx.db.$transaction(async (tx) => {
    const card = await tx.timecard.findFirst({
      where: {
        staffProfileId: input.staffProfileId,
        periodStart: asDate(start),
        status: 'APPROVED',
      },
    })
    if (!card) throw new HttpError(409, 'invalid_state', 'That timecard is not approved')
    await tx.timecard.update({ where: { id: card.id }, data: { status: 'REOPENED' } })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'timecard.reopened',
      subjectType: 'staff',
      subjectId: input.staffProfileId,
      details: { periodStart: start, reason: input.reason },
    })
    await emit(ctx, tx, 'timecard.reopened', null, {
      staffProfileId: input.staffProfileId,
      periodStart: start,
      reason: input.reason,
    })
  })
  return listTimecards(ctx, { date: input.date })
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const hours = (minutes: number) => (minutes / 60).toFixed(2)

function localTime(iso: string | null, timezone: string) {
  if (!iso) return ''
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

/**
 * Approved hours for a period as CSV: one row per shift, then a summary row per person. Pay
 * columns only for callers allowed to see pay. The hand-off to payroll.
 */
export async function exportTimecards(ctx: TenantContext, query: PeriodQuery) {
  assertManager(ctx)
  const view = await listTimecards(ctx, query)
  const pay = await canSeePay(ctx)
  const stores = await ctx.db.store.findMany({ select: { id: true, name: true, timezone: true } })
  const store = new Map(stores.map((s) => [s.id, s]))
  const rates = pay
    ? await payRateHistory(
        ctx,
        view.timecards.map((t) => t.staff.id),
      )
    : null
  const header = [
    'type',
    'staff_id',
    'staff_name',
    'store',
    'business_day',
    'start_local',
    'end_local',
    'break_minutes',
    'worked_hours',
    ...(pay ? ['rate_per_hour', 'currency', 'gross'] : []),
  ]
  const rows: unknown[][] = [header]
  for (const t of view.timecards.filter((c) => c.status === 'APPROVED' && c.shifts.length > 0)) {
    const history = rates?.get(t.staff.id) ?? []
    for (const sh of t.shifts) {
      const st = store.get(sh.storeId)
      const rate = history.find((r) => r.from <= sh.businessDay)
      rows.push([
        'shift',
        t.staff.id,
        t.staff.displayName,
        st?.name ?? sh.storeId,
        sh.businessDay,
        localTime(sh.startAt, st?.timezone ?? 'UTC'),
        localTime(sh.endAt, st?.timezone ?? 'UTC'),
        sh.breakMinutes,
        hours(sh.workedMinutes),
        ...(pay
          ? [
              rate ? (rate.rateMinor / 100).toFixed(2) : '',
              rate?.currency ?? '',
              rate ? (Math.round((sh.workedMinutes * rate.rateMinor) / 60) / 100).toFixed(2) : '',
            ]
          : []),
      ])
    }
    rows.push([
      'total',
      t.staff.id,
      t.staff.displayName,
      '',
      `${view.periodStart}..${view.periodEnd}`,
      '',
      '',
      t.breakMinutes,
      hours(t.workedMinutes),
      ...(pay ? ['', t.pay?.currency ?? '', t.pay ? (t.pay.grossMinor / 100).toFixed(2) : ''] : []),
    ])
  }
  return {
    filename: `timecards-${view.periodStart}-${view.periodEnd}.csv`,
    csv: `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`,
  }
}

/** Who is clocked in now (or at `at`), per store. */
export async function whoIsWorking(ctx: TenantContext, query: { at?: string; storeId?: string }) {
  assertManager(ctx)
  const at = query.at ? new Date(query.at) : new Date()
  const shifts = await ctx.db.shift.findMany({
    where: {
      startAt: { lte: at },
      OR: [{ endAt: null }, { endAt: { gt: at } }],
      ...(query.storeId ? { storeId: query.storeId } : {}),
    },
    include: { staffProfile: { select: { id: true, displayName: true } } },
    orderBy: { startAt: 'asc' },
  })
  const recentOnly = shifts.filter(
    (s) => !query.at || s.endAt !== null || at.getTime() - s.startAt.getTime() < 24 * 3_600_000,
  )
  return {
    at: at.toISOString(),
    working: recentOnly
      .filter((s) => canAccessStore(ctx, s.storeId) && !s.flags.includes('OUT_WITHOUT_IN'))
      .map((s) => {
        const breaks = s.breaks as { start: string; end: string | null }[]
        return {
          staff: s.staffProfile,
          storeId: s.storeId,
          since: s.startAt.toISOString(),
          onBreak: breaks.some(
            (b) =>
              Date.parse(b.start) <= at.getTime() && (!b.end || Date.parse(b.end) > at.getTime()),
          ),
        }
      }),
  }
}

/** Shifts over a range of business days (at most 62), with the same visibility as timecards. */
export async function listShifts(
  ctx: TenantContext,
  query: {
    from: string
    to: string
    staffProfileId?: string | undefined
    storeId?: string | undefined
  },
) {
  const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000
  if (days < 0 || days > 62)
    throw new HttpError(400, 'validation_error', 'The range must be 0 to 62 days')
  const people = await visibleStaff(ctx, query.staffProfileId)
  const names = new Map(people.map((p) => [p.id, p.displayName]))
  const [s, shifts, stores] = await Promise.all([
    settings(ctx),
    ctx.db.shift.findMany({
      where: {
        staffProfileId: { in: people.map((p) => p.id) },
        businessDay: { gte: asDate(query.from), lte: asDate(query.to) },
        ...(query.storeId ? { storeId: query.storeId } : {}),
      },
      orderBy: { startAt: 'asc' },
    }),
    ctx.db.store.findMany({ select: { id: true, timezone: true, dayCutoffMinutes: true } }),
  ])
  const storeById = new Map(stores.map((st) => [st.id, st]))
  return {
    data: shifts
      .filter((sh) => ctx.role === 'STAFF' || canAccessStore(ctx, sh.storeId))
      .map((sh) => {
        const live = withLiveFlags(
          sh,
          storeById.get(sh.storeId) ?? { timezone: 'UTC', dayCutoffMinutes: 240 },
          s.maxShiftHours,
        )
        return {
          ...live,
          staffName: names.get(sh.staffProfileId) ?? '',
          startAt: live.startAt.toISOString(),
          endAt: live.endAt?.toISOString() ?? null,
        }
      }),
  }
}
