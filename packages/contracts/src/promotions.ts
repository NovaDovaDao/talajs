import { PromotionCondition, PromotionReward } from './api/promotions.js'

/**
 * Which promotions apply to an order, and how (docs/design/promotions.md). Pure, so the API and
 * a register work it out the same way. It plans discounts; the caller records them and reprices.
 *
 * Rules:
 * - A promotion applies at most once per order, only while active, in its stores and window.
 * - Every condition must hold. A condition or reward of a kind this version doesn't know makes
 *   the promotion not apply (an older register never misprices a newer promotion).
 * - `payment`: the whole balance is being paid in one payment through that payment module.
 * - The reward never counts towards qualifying: the rest of the order must come to more than
 *   zero, and to at least `min_subtotal`, before tax.
 * - `free_item`: matching lines without a discount are discounted first, by their base price per
 *   unit (extras stay charged); what's left is added as a new line by the caller.
 * - Higher `priority` first; a line discounted by one promotion isn't discounted by another.
 */

export interface PromotionRule {
  id: string
  name: string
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
  unitPriceMinor: number
  modifiersTotalMinor: number
  quantity: number
  voided: boolean
  /** Discounts already on the line. */
  discountMinor: number
}

export interface PromotionOrder {
  storeId: string
  lines: PromotionOrderLine[]
  /** Promotions already applied to the order. */
  appliedPromotionIds: string[]
}

export interface PromotionPayment {
  method: string
  provider: string | null
}

export interface PlannedPromotion {
  promotion: { id: string; name: string }
  /** Discounts on lines already in the order. */
  discounts: { lineId: string; discountMinor: number }[]
  /** A line to add, free (its price is the catalog's, so the caller fills it in). */
  add: { variantId: string; quantity: number } | null
}

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : null)

export function planPromotions(
  rules: PromotionRule[],
  order: PromotionOrder,
  payment: PromotionPayment | null,
  now: Date = new Date(),
): PlannedPromotion[] {
  const taken = new Set(order.lines.filter((l) => l.voided || l.discountMinor > 0).map((l) => l.id))
  const plans: PlannedPromotion[] = []
  const sorted = [...rules].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))

  for (const rule of sorted) {
    if (rule.status !== 'ACTIVE' || rule.archivedAt) continue
    if (order.appliedPromotionIds.includes(rule.id)) continue
    if (rule.storeIds && !rule.storeIds.includes(order.storeId)) continue
    const start = time(rule.startsAt)
    const end = time(rule.endsAt)
    if ((start !== null && now.getTime() < start) || (end !== null && now.getTime() >= end)) {
      continue
    }
    const conditions = rule.conditions.map((c) => PromotionCondition.safeParse(c))
    const reward = PromotionReward.safeParse(rule.reward)
    if (!reward.success || conditions.some((c) => !c.success)) continue
    const known = conditions.flatMap((c) => (c.success ? [c.data] : []))

    const paymentOk = known.every(
      (c) =>
        c.kind !== 'payment' ||
        (payment !== null && payment.method === c.method && c.provider === payment.provider),
    )
    if (!paymentOk) continue

    // The reward: matching undiscounted lines first, then a new line for the rest.
    const { variantId, quantity } = reward.data
    let left = quantity
    const discounts: PlannedPromotion['discounts'] = []
    for (const line of order.lines) {
      if (left === 0) break
      if (taken.has(line.id) || line.variantId !== variantId) continue
      const units = Math.min(left, line.quantity)
      const perUnit = Math.max(
        0,
        Math.min(line.unitPriceMinor, line.unitPriceMinor + line.modifiersTotalMinor),
      )
      discounts.push({ lineId: line.id, discountMinor: perUnit * units })
      left -= units
    }

    // The rest of the order, before the reward.
    const rest =
      order.lines.reduce(
        (sum, l) =>
          l.voided
            ? sum
            : sum + (l.unitPriceMinor + l.modifiersTotalMinor) * l.quantity - l.discountMinor,
        0,
      ) - discounts.reduce((s, d) => s + d.discountMinor, 0)
    if (rest <= 0) continue
    const minimum = known.find((c) => c.kind === 'min_subtotal')
    if (minimum && rest < minimum.minor) continue

    for (const d of discounts) taken.add(d.lineId)
    plans.push({
      promotion: { id: rule.id, name: rule.name },
      discounts,
      add: left > 0 ? { variantId, quantity: left } : null,
    })
  }
  return plans
}
