import { PromotionCondition, PromotionReward, type PromotionTarget } from './api/promotions.js'
import { divRoundHalfUp, safeMul } from './money.js'

/**
 * Which promotions apply to an order, and how (docs/design/promotions.md). Pure, so the API and
 * a register work it out the same way. It plans discounts; the caller records them and reprices.
 *
 * Rules:
 * - A promotion applies at most once per order, only while active, in its stores and window.
 * - A `CODE` promotion applies only once its code has been entered (`codePromotionIds`).
 * - Every condition must hold. A condition or reward of a kind this version doesn't know makes
 *   the promotion not apply (an older register never misprices a newer promotion).
 * - `payment`: the whole balance is being paid in one payment through that payment module.
 *   Without one, an automatic promotion applies as the order is built (no payment is passed).
 * - `schedule`: the time now, in the store's time zone, is inside the window on one of its days.
 * - The reward never counts towards qualifying: the rest of the order must come to more than
 *   zero, and to at least `min_subtotal`, before tax.
 * - `contains`: at least that many units of the target, not counting units the reward makes free.
 * - `free_item`: matching lines without a discount are discounted first, by their base price per
 *   unit (extras stay charged); what's left is added as a new line by the caller.
 * - `percent_off` / `amount_off`: on the whole order (an order-wide discount, shared over the
 *   lines), or a percentage on each of the target's lines.
 * - Higher `priority` first; a line discounted by one promotion isn't discounted by another.
 * - `onSkip` hears why a promotion didn't apply, so a register can say why a code didn't work.
 */

export interface PromotionRule {
  id: string
  name: string
  /** `AUTOMATIC` when absent. */
  trigger?: string
  conditions: unknown[]
  reward: unknown
  startsAt: Date | string | null
  endsAt: Date | string | null
  storeIds: string[] | null
  priority: number
  status: string
  archivedAt?: Date | string | null
}

export interface PromotionOrderLine {
  id: string
  variantId: string | null
  itemId?: string | null
  categoryIds?: string[]
  unitPriceMinor: number
  modifiersTotalMinor: number
  quantity: number
  voided: boolean
  /** Discounts already on the line. */
  discountMinor: number
  /** A promotion already discounts the line; when absent, any discount counts. */
  promoted?: boolean
}

export interface PromotionOrder {
  storeId: string
  /** The store's IANA time zone, for `schedule` conditions. UTC when absent. */
  timezone?: string
  lines: PromotionOrderLine[]
  /** Promotions already applied to the order. */
  appliedPromotionIds: string[]
  /** `CODE` promotions whose code was entered. */
  codePromotionIds?: string[]
}

export interface PromotionPayment {
  method: string
  provider: string | null
}

export interface PlannedDiscount {
  /** Null for the whole order. */
  lineId: string | null
  kind: 'AMOUNT' | 'PERCENT'
  /** Minor units for `AMOUNT`; basis points for `PERCENT`. */
  value: number
  /** What it comes to now (an estimate for order-wide ones, which manual discounts follow). */
  discountMinor: number
}

export interface PlannedPromotion {
  promotion: { id: string; name: string }
  /** Discounts on lines already in the order, or on the whole order. */
  discounts: PlannedDiscount[]
  /** A line to add, free (its price is the catalog's, so the caller fills it in). */
  add: { variantId: string; quantity: number } | null
}

export type PromotionSkipReason =
  | 'inactive'
  | 'not_entered'
  | 'already_applied'
  | 'store'
  | 'not_started'
  | 'ended'
  | 'schedule'
  | 'unknown_kind'
  | 'payment'
  | 'contains'
  | 'min_subtotal'
  | 'nothing_to_discount'

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : null)

export function matchesTarget(target: PromotionTarget, line: PromotionOrderLine): boolean {
  return (
    (line.variantId !== null && (target.variantIds?.includes(line.variantId) ?? false)) ||
    (line.itemId != null && (target.itemIds?.includes(line.itemId) ?? false)) ||
    (line.categoryIds ?? []).some((c) => target.categoryIds?.includes(c) ?? false)
  )
}

/** Whether a promotion's conditions depend on how the order is paid. */
export const dependsOnPayment = (conditions: unknown[]) =>
  conditions.some((c) => (c as { kind?: unknown } | null)?.kind === 'payment')

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** The day of the week (0 = Sunday) and minutes since midnight at an instant, in a time zone. */
export function localClock(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  return {
    day: WEEKDAYS.indexOf(parts.weekday ?? ''),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  }
}

const clockMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Whether `at` falls in a schedule: from–to on its days, running past midnight if to < from. */
export function inSchedule(
  schedule: { days?: number[] | undefined; from: string; to: string },
  at: Date,
  timeZone: string,
) {
  const { day, minutes } = localClock(at, timeZone)
  const from = clockMinutes(schedule.from)
  const to = clockMinutes(schedule.to)
  const on = (d: number) => !schedule.days || schedule.days.includes(d)
  if (from < to) return on(day) && minutes >= from && minutes < to
  if (minutes >= from) return on(day)
  return minutes < to && on((day + 6) % 7)
}

const remaining = (l: PromotionOrderLine) =>
  l.voided
    ? 0
    : Math.max(0, (l.unitPriceMinor + l.modifiersTotalMinor) * l.quantity - l.discountMinor)

export function planPromotions(
  rules: PromotionRule[],
  order: PromotionOrder,
  payment: PromotionPayment | null,
  now: Date = new Date(),
  onSkip?: (promotionId: string, reason: PromotionSkipReason) => void,
): PlannedPromotion[] {
  const taken = new Set(
    order.lines.filter((l) => l.voided || (l.promoted ?? l.discountMinor > 0)).map((l) => l.id),
  )
  const plans: PlannedPromotion[] = []
  const sorted = [...rules].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
  const total = order.lines.reduce((s, l) => s + remaining(l), 0)
  // What order-wide promotions planned so far take, so later ones don't count it again.
  let orderWide = 0

  for (const rule of sorted) {
    const skip = (reason: PromotionSkipReason) => onSkip?.(rule.id, reason)
    if (rule.status !== 'ACTIVE' || rule.archivedAt) {
      skip('inactive')
      continue
    }
    if (rule.trigger === 'CODE' && !order.codePromotionIds?.includes(rule.id)) {
      skip('not_entered')
      continue
    }
    if (order.appliedPromotionIds.includes(rule.id)) {
      skip('already_applied')
      continue
    }
    if (rule.storeIds && !rule.storeIds.includes(order.storeId)) {
      skip('store')
      continue
    }
    const start = time(rule.startsAt)
    const end = time(rule.endsAt)
    if (start !== null && now.getTime() < start) {
      skip('not_started')
      continue
    }
    if (end !== null && now.getTime() >= end) {
      skip('ended')
      continue
    }
    const conditions = rule.conditions.map((c) => PromotionCondition.safeParse(c))
    const reward = PromotionReward.safeParse(rule.reward)
    if (!reward.success || conditions.some((c) => !c.success)) {
      skip('unknown_kind')
      continue
    }
    const known = conditions.flatMap((c) => (c.success ? [c.data] : []))
    const schedule = known.find((c) => c.kind === 'schedule')
    if (schedule && !inSchedule(schedule, now, order.timezone ?? 'UTC')) {
      skip('schedule')
      continue
    }

    const paymentOk = known.every(
      (c) =>
        c.kind !== 'payment' ||
        (payment !== null && payment.method === c.method && c.provider === payment.provider),
    )
    if (!paymentOk) {
      skip('payment')
      continue
    }

    const discounts: PlannedDiscount[] = []
    let add: PlannedPromotion['add'] = null
    /** Units the reward makes free, by line: they don't count towards `contains`. */
    const freeUnits = new Map<string, number>()
    const r = reward.data
    if (r.kind === 'free_item') {
      // Matching undiscounted lines first, then a new line for the rest.
      let left = r.quantity
      for (const line of order.lines) {
        if (left === 0) break
        if (taken.has(line.id) || line.variantId !== r.variantId) continue
        const units = Math.min(left, line.quantity)
        const perUnit = Math.max(
          0,
          Math.min(line.unitPriceMinor, line.unitPriceMinor + line.modifiersTotalMinor),
        )
        discounts.push({
          lineId: line.id,
          kind: 'AMOUNT',
          value: perUnit * units,
          discountMinor: perUnit * units,
        })
        freeUnits.set(line.id, units)
        left -= units
      }
      if (left > 0) add = { variantId: r.variantId, quantity: left }
    } else if (r.target === 'order') {
      const base = total - orderWide
      const amount =
        r.kind === 'amount_off'
          ? Math.min(r.minor, base)
          : divRoundHalfUp(safeMul(base, r.bps), 10_000)
      if (amount > 0) {
        discounts.push({
          lineId: null,
          kind: r.kind === 'amount_off' ? 'AMOUNT' : 'PERCENT',
          value: r.kind === 'amount_off' ? r.minor : r.bps,
          discountMinor: amount,
        })
      }
    } else {
      for (const line of order.lines) {
        if (taken.has(line.id) || !matchesTarget(r.target, line)) continue
        const amount = divRoundHalfUp(safeMul(remaining(line), r.bps), 10_000)
        if (amount > 0) {
          discounts.push({ lineId: line.id, kind: 'PERCENT', value: r.bps, discountMinor: amount })
        }
      }
    }

    // The rest of the order, before the reward.
    const rewardLines = discounts.reduce(
      (s, d) => s + (r.kind === 'free_item' ? d.discountMinor : 0),
      0,
    )
    const rest = total - orderWide - rewardLines
    if (rest <= 0) {
      skip('nothing_to_discount')
      continue
    }
    const minimum = known.find((c) => c.kind === 'min_subtotal')
    if (minimum && rest < minimum.minor) {
      skip('min_subtotal')
      continue
    }
    const containsOk = known.every((c) => {
      if (c.kind !== 'contains') return true
      const units = order.lines.reduce(
        (s, l) =>
          !l.voided && matchesTarget(c.target, l) ? s + l.quantity - (freeUnits.get(l.id) ?? 0) : s,
        0,
      )
      return units >= c.quantity
    })
    if (!containsOk) {
      skip('contains')
      continue
    }
    if (discounts.length === 0 && !add) {
      skip('nothing_to_discount')
      continue
    }

    for (const d of discounts) {
      if (d.lineId) taken.add(d.lineId)
      else orderWide += d.discountMinor
    }
    plans.push({ promotion: { id: rule.id, name: rule.name }, discounts, add })
  }
  return plans
}
