import { z } from 'zod'
import { Currency, divRoundHalfUp, MinorUnits, NonNegativeMinorUnits, safeMul } from './money.js'

/**
 * Order pricing. This is the single implementation used by the API *and* by offline terminals,
 * so a sale totals identically wherever it's computed.
 *
 * Rules:
 * - Amounts are integer minor units; one currency per order.
 * - A line's total is `(unitPrice + Σ modifier deltas) × quantity`. Voided lines count as zero.
 * - A line's discount (promotions, manual discounts) comes off its total, never below zero. Tax
 *   is computed on what's left: the line's `amountMinor`.
 * - Tax is computed **per tax rate, per order**: line amounts are grouped by `taxRateBps`
 *   and each group is rounded once (half away from zero). This avoids per-line rounding drift.
 * - `pricesIncludeTax = false` (US-style): prices are net; tax is added on top.
 *   `pricesIncludeTax = true` (VAT-style): prices are gross; tax is extracted from them.
 * - Each line's share of its group's tax (`PricedLine.taxMinor`, for documents that list tax per
 *   line) is proportional to its amount, rounded by largest remainder so the shares add up to the
 *   group's tax exactly.
 * - Invariant: `subtotalMinor + taxMinor === totalMinor`, always.
 */

/** Tax rate in basis points: 825 = 8.25%. */
export const TaxRateBps = z.number().int().min(0).max(100_000)

export const PricingLineInput = z.object({
  unitPriceMinor: NonNegativeMinorUnits,
  quantity: z.number().int().positive(),
  modifierDeltasMinor: z.array(MinorUnits).default([]),
  taxRateBps: TaxRateBps.default(0),
  voided: z.boolean().default(false),
  /** Taken off the line's total (capped at it), in the same terms as prices (gross or net). */
  discountMinor: NonNegativeMinorUnits.default(0),
})
export type PricingLineInput = z.input<typeof PricingLineInput>

export const PricingInput = z.object({
  currency: Currency,
  pricesIncludeTax: z.boolean(),
  lines: z.array(PricingLineInput),
})
export type PricingInput = z.input<typeof PricingInput>

export interface PricedLine {
  /** Unit price including modifier deltas. */
  unitTotalMinor: number
  /** `unitTotalMinor × quantity`, or 0 if voided. Gross when prices include tax, net otherwise. */
  lineTotalMinor: number
  /** What's taken off the line, at most `lineTotalMinor`. */
  discountMinor: number
  /** `lineTotalMinor - discountMinor`: what the line is charged, and what its tax is on. */
  amountMinor: number
  /** The line's share of the order's tax. Included in `lineTotalMinor` when prices include tax. */
  taxMinor: number
}

export interface TaxBreakdown {
  rateBps: number
  /** Net amount the tax applies to. */
  taxableMinor: number
  taxMinor: number
}

export interface PricingResult {
  currency: string
  /** As given: tax is inside the total (show "includes tax") rather than added to it. */
  pricesIncludeTax: boolean
  lines: PricedLine[]
  /** Σ line discounts, in the same terms as prices. Already taken off the subtotal and total. */
  discountMinor: number
  /** Net of tax, after discounts. */
  subtotalMinor: number
  taxMinor: number
  /** What the customer pays (before tips). */
  totalMinor: number
  taxes: TaxBreakdown[]
}

const BPS = 10_000

export function priceOrder(input: PricingInput): PricingResult {
  const { currency, pricesIncludeTax, lines } = PricingInput.parse(input)

  const pricedLines: PricedLine[] = lines.map((line) => {
    const unitTotalMinor = line.modifierDeltasMinor.reduce((sum, d) => sum + d, line.unitPriceMinor)
    if (unitTotalMinor < 0) throw new RangeError('A line cannot have a negative unit total')
    const lineTotalMinor = line.voided ? 0 : safeMul(unitTotalMinor, line.quantity)
    const discountMinor = Math.min(line.discountMinor, lineTotalMinor)
    return {
      unitTotalMinor,
      lineTotalMinor,
      discountMinor,
      amountMinor: lineTotalMinor - discountMinor,
      taxMinor: 0,
    }
  })

  // Group line amounts by tax rate (stable order: ascending rate).
  const byRate = new Map<number, number>()
  lines.forEach((line, i) => {
    const amount = pricedLines[i]?.amountMinor ?? 0
    byRate.set(line.taxRateBps, (byRate.get(line.taxRateBps) ?? 0) + amount)
  })

  const taxes: TaxBreakdown[] = [...byRate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rateBps, amount]) => {
      const taxMinor = pricesIncludeTax
        ? divRoundHalfUp(safeMul(amount, rateBps), BPS + rateBps)
        : divRoundHalfUp(safeMul(amount, rateBps), BPS)
      return { rateBps, taxableMinor: pricesIncludeTax ? amount - taxMinor : amount, taxMinor }
    })

  for (const { rateBps, taxableMinor, taxMinor } of taxes) {
    const group = pricedLines.filter((_, i) => lines[i]?.taxRateBps === rateBps)
    spread(group, taxMinor, pricesIncludeTax ? taxableMinor + taxMinor : taxableMinor)
  }

  const subtotalMinor = taxes.reduce((s, t) => s + t.taxableMinor, 0)
  const taxMinor = taxes.reduce((s, t) => s + t.taxMinor, 0)

  return {
    currency,
    pricesIncludeTax,
    lines: pricedLines,
    discountMinor: pricedLines.reduce((s, l) => s + l.discountMinor, 0),
    subtotalMinor,
    taxMinor,
    totalMinor: subtotalMinor + taxMinor,
    taxes,
  }
}

/** Share `taxMinor` over `group` by line amount (of `base` in total), largest remainder first. */
function spread(group: PricedLine[], taxMinor: number, base: number) {
  if (base === 0 || taxMinor === 0) return
  const shares = group.map((line, index) => {
    const exact = safeMul(line.amountMinor, taxMinor)
    const floor = Math.floor(exact / base)
    return { line, index, floor, remainder: exact - floor * base }
  })
  let left = taxMinor - shares.reduce((s, x) => s + x.floor, 0)
  for (const x of shares) x.line.taxMinor = x.floor
  for (const x of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (left <= 0) break
    x.line.taxMinor += 1
    left -= 1
  }
}
