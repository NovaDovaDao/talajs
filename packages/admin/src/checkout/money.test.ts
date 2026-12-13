import { formatMoney } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { money } from './money'

describe('checkout money', () => {
  it('formats like formatMoney', () => {
    for (const [minor, currency] of [
      [123456, 'USD'],
      [5, 'USD'],
      [1500, 'JPY'],
      [12345, 'KWD'],
    ] as const) {
      expect(money(minor, currency)).toBe(formatMoney(minor, currency))
    }
  })
})
