import { describe, expect, it } from 'vitest'
import { adjustPrice } from './price-adjust.js'

describe('adjustPrice', () => {
  it('raises by a percentage and rounds to a step', () => {
    expect(adjustPrice(450, { kind: 'PERCENT', bps: 500 })).toBe(473) // 472.5 → 473
    expect(adjustPrice(450, { kind: 'PERCENT', bps: 500 }, 5)).toBe(475)
    expect(adjustPrice(450, { kind: 'PERCENT', bps: 500 }, 25)).toBe(475)
    expect(adjustPrice(450, { kind: 'PERCENT', bps: 1000 }, 50)).toBe(500) // 495 → 500
  })

  it('lowers by an amount, never below zero', () => {
    expect(adjustPrice(350, { kind: 'AMOUNT', minor: -50 })).toBe(300)
    expect(adjustPrice(30, { kind: 'AMOUNT', minor: -50 })).toBe(0)
    expect(adjustPrice(350, { kind: 'PERCENT', bps: -10_000 })).toBe(0)
  })
})
