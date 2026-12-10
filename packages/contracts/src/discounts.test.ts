import { describe, expect, it } from 'vitest'
import { allocateDiscounts, lineDiscountLabel } from './discounts.js'

const lines = [
  { id: 'a', totalMinor: 400 },
  { id: 'b', totalMinor: 200 },
  { id: 'c', totalMinor: 0 }, // voided
]
const amount = (id: string, lineId: string | null, value: number) => ({
  id,
  lineId,
  kind: 'AMOUNT' as const,
  value,
})
const percent = (id: string, lineId: string | null, value: number) => ({
  id,
  lineId,
  kind: 'PERCENT' as const,
  value,
})

describe('allocateDiscounts', () => {
  it('applies line discounts, capped at the line', () => {
    const r = allocateDiscounts(lines, [
      amount('x', 'b', 500),
      percent('y', 'a', 2500),
      amount('z', 'c', 100),
    ])
    expect(Object.fromEntries(r.amounts)).toEqual({ x: 200, y: 100, z: 0 })
    expect(Object.fromEntries(r.byLine)).toEqual({ a: 100, b: 200, c: 0 })
  })

  it('applies order discounts after line ones, shared by what is left', () => {
    // Line a: 400 − 100 (25%) = 300 left; b: 200. 10% of 500 = 50, shared 30 / 20.
    const r = allocateDiscounts(lines, [percent('o', null, 1000), percent('l', 'a', 2500)])
    expect(r.amounts.get('o')).toBe(50)
    expect(Object.fromEntries(r.byLine)).toEqual({ a: 130, b: 20, c: 0 })
  })

  it('shares by largest remainder so the shares add up', () => {
    const three = [
      { id: 'a', totalMinor: 100 },
      { id: 'b', totalMinor: 100 },
      { id: 'c', totalMinor: 100 },
    ]
    const r = allocateDiscounts(three, [amount('o', null, 100)])
    expect([...r.byLine.values()]).toEqual([34, 33, 33])
  })

  it('never goes below zero', () => {
    const r = allocateDiscounts(lines, [amount('o', null, 10_000), percent('p', null, 10_000)])
    expect(Object.fromEntries(r.amounts)).toEqual({ o: 600, p: 0 })
    expect(Object.fromEntries(r.byLine)).toEqual({ a: 400, b: 200, c: 0 })
  })

  it('keeps every line within its total for many random orders', () => {
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let i = 0; i < 1000; i++) {
      const ls = Array.from({ length: 1 + rand(5) }, (_, k) => ({
        id: `l${k}`,
        totalMinor: rand(3) === 0 ? 0 : rand(5000),
      }))
      const ds = Array.from({ length: rand(4) }, (_, k) => ({
        id: `d${k}`,
        lineId: rand(2) === 0 ? null : `l${rand(ls.length)}`,
        kind: rand(2) === 0 ? ('AMOUNT' as const) : ('PERCENT' as const),
        value: 1 + rand(6000),
      }))
      const r = allocateDiscounts(ls, ds)
      for (const l of ls) {
        const d = r.byLine.get(l.id) ?? 0
        expect(d).toBeGreaterThanOrEqual(0)
        expect(d).toBeLessThanOrEqual(l.totalMinor)
      }
      const totalAmounts = [...r.amounts.values()].reduce((s, v) => s + v, 0)
      const totalLines = [...r.byLine.values()].reduce((s, v) => s + v, 0)
      expect(totalLines).toBe(totalAmounts)
    }
  })
})

describe('lineDiscountLabel', () => {
  it('lists the line discounts, then the order-wide ones', () => {
    const discounts = [
      { lineId: null, label: 'Regular customer' },
      { lineId: 'a', label: 'Free espresso' },
      { lineId: 'b', label: 'Made wrong' },
    ]
    expect(lineDiscountLabel(discounts, 'a')).toBe('Free espresso, Regular customer')
    expect(lineDiscountLabel([], 'a')).toBe('Discount')
  })
})
