import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LOYALTY_TIERS,
  loyaltyMultiplierBps,
  pointsForSpend,
  pointsToRedeem,
  pointsToTakeBack,
  redemptionValueMinor,
} from './loyalty.js'

const rules = { pointsPerUnit: 10, minimumSpendMinor: 0, maxPointsPerOrder: 0 }

describe('loyalty points', () => {
  it('earns per whole unit of the currency, rounded down', () => {
    expect(pointsForSpend(rules, 450, 'USD')).toBe(45)
    expect(pointsForSpend(rules, 459, 'USD')).toBe(45)
    expect(pointsForSpend(rules, 450, 'JPY')).toBe(4500)
    expect(pointsForSpend(rules, 0, 'USD')).toBe(0)
  })

  it('applies the multiplier, the minimum spend and the cap', () => {
    expect(pointsForSpend(rules, 1000, 'USD', 12_500)).toBe(125)
    expect(pointsForSpend({ ...rules, minimumSpendMinor: 500 }, 499, 'USD')).toBe(0)
    expect(pointsForSpend({ ...rules, minimumSpendMinor: 500 }, 500, 'USD')).toBe(50)
    expect(pointsForSpend({ ...rules, maxPointsPerOrder: 30 }, 1000, 'USD')).toBe(30)
  })

  it("picks the highest tier the customer has reached, like Deloco's", () => {
    expect(loyaltyMultiplierBps(DEFAULT_LOYALTY_TIERS, 0)).toBe(10_000)
    expect(loyaltyMultiplierBps(DEFAULT_LOYALTY_TIERS, 3)).toBe(11_000)
    expect(loyaltyMultiplierBps(DEFAULT_LOYALTY_TIERS, 9)).toBe(11_000)
    expect(loyaltyMultiplierBps(DEFAULT_LOYALTY_TIERS, 10)).toBe(12_500)
    expect(loyaltyMultiplierBps([...DEFAULT_LOYALTY_TIERS].reverse(), 12)).toBe(12_500)
  })

  it('spends points as money, never giving more than they are worth', () => {
    // 200 points = $1
    expect(pointsToRedeem(200, 100, 'USD')).toBe(200)
    expect(pointsToRedeem(200, 101, 'USD')).toBe(202)
    expect(pointsToRedeem(3, 1, 'USD')).toBe(1)
    expect(redemptionValueMinor(200, 450, 'USD')).toBe(225)
    expect(redemptionValueMinor(200, 1, 'USD')).toBe(0)
    for (const amount of [1, 7, 99, 333]) {
      expect(
        redemptionValueMinor(3, pointsToRedeem(3, amount, 'USD'), 'USD'),
      ).toBeGreaterThanOrEqual(amount)
    }
  })

  it('takes points back in proportion to the refund', () => {
    expect(pointsToTakeBack(45, 450, 225)).toBe(22)
    expect(pointsToTakeBack(45, 450, 450)).toBe(45)
    expect(pointsToTakeBack(45, 450, 0)).toBe(0)
  })
})
