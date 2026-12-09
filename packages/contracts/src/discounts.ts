import { divRoundHalfUp, safeMul } from './money.js'

/**
 * What each discount on an order comes to, and how much of it falls on each line
 * (docs/design/promotions.md). Pure, so the API and registers agree; `priceOrder` then takes the
 * per-line totals as each line's `discountMinor`.
 *
 * Rules:
 * - Discounts on a line apply before discounts on the whole order, each in the order given
 *   (promotions first, then manual ones, as they were added).
 * - `AMOUNT` takes up to `value` minor units; `PERCENT` takes `value` basis points of what's left,
 *   rounded half up. Nothing goes below zero; a discount on a voided line comes to 0.
 * - An order-wide discount is worked out on what's left of all lines, then shared over the lines
 *   in proportion to what's left of each, largest remainder first, so the shares add up exactly.
 */

export interface DiscountLine {
  id: string
  /** The line's total before discounts; 0 for voided lines. */
  totalMinor: number
}

export interface DiscountRule {
  id: string
  /** Null for the whole order. */
  lineId: string | null
  kind: 'AMOUNT' | 'PERCENT'
  /** Minor units for `AMOUNT`; basis points (10000 = 100%) for `PERCENT`. */
  value: number
}

export interface DiscountAllocation {
  /** Each discount's amount, by discount id. */
  amounts: Map<string, number>
  /** Each line's total discount, by line id. */
  byLine: Map<string, number>
}

const BPS = 10_000

export function allocateDiscounts(
  lines: DiscountLine[],
  discounts: DiscountRule[],
): DiscountAllocation {
  const left = new Map(lines.map((l) => [l.id, Math.max(0, l.totalMinor)]))
  const byLine = new Map(lines.map((l) => [l.id, 0]))
  const amounts = new Map<string, number>()
  const take = (lineId: string, amount: number) => {
    left.set(lineId, (left.get(lineId) ?? 0) - amount)
    byLine.set(lineId, (byLine.get(lineId) ?? 0) + amount)
  }
  const ofValue = (d: DiscountRule, base: number) =>
    d.kind === 'AMOUNT'
      ? Math.min(Math.max(0, d.value), base)
      : Math.min(divRoundHalfUp(safeMul(base, Math.max(0, Math.min(d.value, BPS))), BPS), base)

  for (const d of discounts) {
    if (d.lineId === null) continue
    const base = left.get(d.lineId) ?? 0
    const amount = ofValue(d, base)
    amounts.set(d.id, amount)
    if (amount > 0) take(d.lineId, amount)
  }

  for (const d of discounts) {
    if (d.lineId !== null) continue
    const base = [...left.values()].reduce((s, v) => s + v, 0)
    const amount = ofValue(d, base)
    amounts.set(d.id, amount)
    if (amount === 0) continue
    const shares = lines.map((l, index) => {
      const exact = safeMul(left.get(l.id) ?? 0, amount)
      const floor = Math.floor(exact / base)
      return { id: l.id, index, floor, remainder: exact - floor * base }
    })
    let rest = amount - shares.reduce((s, x) => s + x.floor, 0)
    for (const x of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
      if (rest <= 0) break
      x.floor += 1
      rest -= 1
    }
    for (const x of shares) if (x.floor > 0) take(x.id, x.floor)
  }

  return { amounts, byLine }
}

/**
 * The labels to show under a line: its own discounts, then the order-wide ones (which are shared
 * over every line). "Discount" when none has a label.
 */
export function lineDiscountLabel(
  discounts: readonly { lineId: string | null; label: string }[],
  lineId: string,
): string {
  const labels = [
    ...discounts.filter((d) => d.lineId === lineId),
    ...discounts.filter((d) => d.lineId === null),
  ].map((d) => d.label)
  return [...new Set(labels)].join(', ') || 'Discount'
}
