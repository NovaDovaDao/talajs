import type { LoyaltyTier } from './api/loyalty.js'
import { type Currency, minorUnitDigits, safeMul } from './money.js'

/**
 * Loyalty point math (docs/design/loyalty.md), shared by the API and registers. The rules follow
 * the Deloco protocol's `LoyaltyFacet`, with integer points rounded down when earned and up when
 * spent.
 */

export interface LoyaltyRules {
  pointsPerUnit: number
  redemptionRate: number
  minimumSpendMinor: number
  /** 0 means no cap. */
  maxPointsPerOrder: number
  referrerBounty: number
  refereeWelcome: number
  tiers: LoyaltyTier[]
}

/** Deloco's fixed tiers: 1.1× from 3 completed orders, 1.25× from 10. */
export const DEFAULT_LOYALTY_TIERS: LoyaltyTier[] = [
  { minOrders: 3, multiplierBps: 11_000 },
  { minOrders: 10, multiplierBps: 12_500 },
]

const BPS = 10_000

/** The multiplier for a customer with this many completed orders (10000 = 1×). */
export function loyaltyMultiplierBps(tiers: readonly LoyaltyTier[], completedOrders: number) {
  let best: LoyaltyTier | undefined
  for (const t of tiers) {
    if (completedOrders >= t.minOrders && (!best || t.minOrders > best.minOrders)) best = t
  }
  return best?.multiplierBps ?? BPS
}

/**
 * Points an order earns for what was spent, before any welcome bonus. Nothing under the minimum
 * spend; capped at `maxPointsPerOrder` when there is one.
 */
export function pointsForSpend(
  rules: Pick<LoyaltyRules, 'pointsPerUnit' | 'minimumSpendMinor' | 'maxPointsPerOrder'>,
  spendMinor: number,
  currency: Currency,
  multiplierBps = BPS,
): number {
  if (spendMinor <= 0 || spendMinor < rules.minimumSpendMinor) return 0
  const unit = 10 ** minorUnitDigits(currency)
  const points = Math.floor(
    safeMul(safeMul(spendMinor, rules.pointsPerUnit), multiplierBps) / (unit * BPS),
  )
  return rules.maxPointsPerOrder > 0 ? Math.min(points, rules.maxPointsPerOrder) : points
}

/** Points it takes to take this amount off (rounded up: points never buy more than they're worth). */
export function pointsToRedeem(redemptionRate: number, amountMinor: number, currency: Currency) {
  const unit = 10 ** minorUnitDigits(currency)
  return Math.ceil(safeMul(amountMinor, redemptionRate) / unit)
}

/** What these points are worth as a discount, in minor units (rounded down). */
export function redemptionValueMinor(redemptionRate: number, points: number, currency: Currency) {
  if (points <= 0 || redemptionRate <= 0) return 0
  const unit = 10 ** minorUnitDigits(currency)
  return Math.floor(safeMul(points, unit) / redemptionRate)
}

/** The share of an order's points a refund takes back: proportional, all of it once fully refunded. */
export function pointsToTakeBack(earned: number, spendMinor: number, refundedMinor: number) {
  if (earned <= 0 || refundedMinor <= 0) return 0
  if (refundedMinor >= spendMinor) return earned
  return Math.floor(safeMul(earned, refundedMinor) / spendMinor)
}
