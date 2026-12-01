import { type ClockEventKind, uuidv7 } from '@talajs/contracts'
import { HttpError, notFound } from '../errors.js'
import { emit } from '../events/publish.js'
import { businessDayEnd, businessDayOf, payPeriodOf } from '../lib/business-day.js'
import type { TenantContext, TenantTx } from '../types.js'

export interface PunchInput {
  id: string
  staffProfileId: string
  storeId: string
  terminalId: string | null
  kind: ClockEventKind
  at: Date
  source: 'REGISTER' | 'WEB' | 'CORRECTION'
  actor: string
  correctsId?: string | null
  voids?: boolean
  reason?: string | null
}

interface EventRow {
  id: string
  staffProfileId: string
  storeId: string
  kind: ClockEventKind
  at: Date
  recordedAt: Date
  correctsId: string | null
  voids: boolean
}

interface StoreInfo {
  timezone: string
  dayCutoffMinutes: number
}

/** Refuse changes inside an approved timecard: reopen it first. */
export async function assertUnlocked(tx: TenantTx, staffProfileId: string, businessDay: string) {
  const day = new Date(`${businessDay}T00:00:00Z`)
  const card = await tx.timecard.findFirst({
    where: {
      staffProfileId,
      status: 'APPROVED',
      periodStart: { lte: day },
      periodEnd: { gte: day },
    },
    select: { periodStart: true },
  })
  if (card) {
    throw new HttpError(
      409,
      'invalid_state',
      `The timecard for the period starting ${card.periodStart.toISOString().slice(0, 10)} is approved; reopen it first`,
    )
  }
}

export async function storeInfo(tx: TenantTx, storeId: string): Promise<StoreInfo> {
  const store = await tx.store.findUnique({
    where: { id: storeId },
    select: { timezone: true, dayCutoffMinutes: true },
  })
  if (!store) throw notFound('Store')
  return store
}

/**
 * Record a punch, once: a retried punch (same id) returns the first. Shifts for the person are
 * rebuilt in the same transaction.
 */
export async function recordPunch(ctx: TenantContext, tx: TenantTx, input: PunchInput) {
  const existing = await tx.clockEvent.findUnique({ where: { id: input.id } })
  if (existing) return { event: existing, created: false }
  const store = await storeInfo(tx, input.storeId)
  await assertUnlocked(
    tx,
    input.staffProfileId,
    businessDayOf(input.at, store.timezone, store.dayCutoffMinutes),
  )
  const event = await tx.clockEvent.create({
    data: {
      id: input.id,
      tenantId: ctx.tenantId,
      staffProfileId: input.staffProfileId,
      storeId: input.storeId,
      terminalId: input.terminalId,
      kind: input.kind,
      at: input.at,
      source: input.source,
      actor: input.actor,
      correctsId: input.correctsId ?? null,
      voids: input.voids ?? false,
      reason: input.reason ?? null,
    },
  })
  await rebuildShifts(ctx, tx, input.staffProfileId)
  if (input.source !== 'CORRECTION' && (input.kind === 'CLOCK_IN' || input.kind === 'CLOCK_OUT')) {
    await emit(ctx, tx, input.kind === 'CLOCK_IN' ? 'shift.started' : 'shift.ended', null, {
      staffProfileId: input.staffProfileId,
      storeId: input.storeId,
      clockEventId: event.id,
    })
  }
  return { event, created: true }
}

/** The punches that count: not replaced or voided by a correction, and not voids themselves. */
export function effectiveEvents<T extends EventRow>(events: T[]) {
  const superseded = new Set(events.flatMap((e) => (e.correctsId ? [e.correctsId] : [])))
  return events
    .filter((e) => !superseded.has(e.id) && !e.voids)
    .sort(
      (a, b) => a.at.getTime() - b.at.getTime() || a.recordedAt.getTime() - b.recordedAt.getTime(),
    )
}

interface Built {
  id: string
  storeId: string
  startAt: Date
  endAt: Date | null
  breaks: { start: Date; end: Date | null }[]
  flags: Set<string>
}

/**
 * Rebuild a person's shifts from their punches. Deterministic: a shift's id is the id of the
 * punch that started it, so ids survive rebuilds.
 */
export async function rebuildShifts(ctx: TenantContext, tx: TenantTx, staffProfileId: string) {
  const events = await tx.clockEvent.findMany({
    where: { staffProfileId },
    select: {
      id: true,
      staffProfileId: true,
      storeId: true,
      kind: true,
      at: true,
      recordedAt: true,
      correctsId: true,
      voids: true,
    },
  })
  const shifts: Built[] = []
  let open: Built | null = null
  for (const e of effectiveEvents(events)) {
    switch (e.kind) {
      case 'CLOCK_IN': {
        // A clock-in while a shift is open: the open one is the problem (a forgotten
        // clock-out), and stays open, flagged at read time as past the day's end or too long.
        const next: Built = {
          id: e.id,
          storeId: e.storeId,
          startAt: e.at,
          endAt: null,
          breaks: [],
          flags: new Set(),
        }
        shifts.push(next)
        open = next
        break
      }
      case 'BREAK_START':
        if (open && !open.breaks.some((b) => b.end === null))
          open.breaks.push({ start: e.at, end: null })
        break
      case 'BREAK_END': {
        const br = open?.breaks.find((b) => b.end === null)
        if (br) br.end = e.at
        break
      }
      case 'CLOCK_OUT':
        if (open) {
          for (const br of open.breaks) {
            if (br.end === null) {
              br.end = e.at
              open.flags.add('BREAK_OPEN')
            }
          }
          open.endAt = e.at
          open = null
        } else {
          shifts.push({
            id: e.id,
            storeId: e.storeId,
            startAt: e.at,
            endAt: e.at,
            breaks: [],
            flags: new Set(['OUT_WITHOUT_IN']),
          })
        }
        break
    }
  }
  // Overlaps between closed shifts (e.g. after a correction moved one).
  const sorted = [...shifts].sort((a, b) => a.startAt.getTime() - b.startAt.getTime())
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1] as Built
    const cur = sorted[i] as Built
    if (prev.endAt && prev.endAt > cur.startAt && !prev.flags.has('OUT_WITHOUT_IN')) {
      prev.flags.add('OVERLAP')
      cur.flags.add('OVERLAP')
    }
  }

  const stores = new Map<string, StoreInfo>()
  for (const s of shifts)
    if (!stores.has(s.storeId)) stores.set(s.storeId, await storeInfo(tx, s.storeId))
  await tx.shift.deleteMany({ where: { staffProfileId } })
  if (shifts.length === 0) return
  await tx.shift.createMany({
    data: shifts.map((s) => {
      const store = stores.get(s.storeId) as StoreInfo
      const breakMs = s.breaks.reduce(
        (sum, b) => sum + ((b.end ?? s.endAt)?.getTime() ?? b.start.getTime()) - b.start.getTime(),
        0,
      )
      const worked = s.endAt ? Math.max(0, s.endAt.getTime() - s.startAt.getTime() - breakMs) : 0
      return {
        id: s.id,
        tenantId: ctx.tenantId,
        staffProfileId,
        storeId: s.storeId,
        startAt: s.startAt,
        endAt: s.endAt,
        breakMinutes: Math.round(breakMs / 60_000),
        workedMinutes: Math.round(worked / 60_000),
        businessDay: new Date(
          `${businessDayOf(s.startAt, store.timezone, store.dayCutoffMinutes)}T00:00:00Z`,
        ),
        flags: [...s.flags],
        breaks: s.breaks.map((b) => ({
          start: b.start.toISOString(),
          end: b.end?.toISOString() ?? null,
        })),
      }
    }),
  })
}

export interface ShiftRow {
  id: string
  staffProfileId: string
  storeId: string
  startAt: Date
  endAt: Date | null
  breakMinutes: number
  workedMinutes: number
  businessDay: Date
  flags: string[]
  breaks: unknown
}

/**
 * Flags that depend on the clock (an open shift past its business day, or too long so far) are
 * worked out when the shift is read.
 */
export function withLiveFlags(
  shift: ShiftRow,
  store: StoreInfo,
  maxShiftHours: number,
  now = new Date(),
) {
  const flags = new Set(shift.flags)
  const day = shift.businessDay.toISOString().slice(0, 10)
  const end = shift.endAt ?? now
  if (end.getTime() - shift.startAt.getTime() > maxShiftHours * 3_600_000) flags.add('TOO_LONG')
  if (!shift.endAt && now > businessDayEnd(day, store.timezone, store.dayCutoffMinutes)) {
    flags.add('OPEN_PAST_DAY_END')
  }
  return {
    ...shift,
    businessDay: day,
    flags: [...flags],
    workedMinutes: shift.endAt ? shift.workedMinutes : 0,
    breaks: shift.breaks as { start: string; end: string | null }[],
  }
}

/** A new punch id for server-made events (corrections); registers bring their own. */
export const newEventId = () => uuidv7()

export { payPeriodOf }
