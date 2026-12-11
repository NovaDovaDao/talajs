import { describe, expect, it } from 'vitest'
import { currentHourIndex, percentChange, segments, trimHours } from './overview'

const hour = (h: number, salesMinor = 0, typicalMinor: number | null = null) => ({
  hour: h,
  salesMinor,
  typicalMinor,
})

describe('trimHours', () => {
  it('keeps one quiet hour either side of the busy ones', () => {
    const hours = Array.from({ length: 24 }, (_, i) => hour((i + 4) % 24))
    hours[4] = hour(8, 500)
    hours[10] = hour(14, 0, 300)
    expect(trimHours(hours).map((h) => h.hour)).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15])
  })
  it('is empty on a day with nothing', () => {
    expect(trimHours([hour(4), hour(5)])).toEqual([])
  })
})

describe('currentHourIndex', () => {
  it('finds the store-local hour', () => {
    const hours = Array.from({ length: 24 }, (_, i) => hour((i + 4) % 24))
    // 15:30 UTC is 09:30 in El Salvador (UTC−6): index 5 when the day starts at 4.
    expect(currentHourIndex(hours, 'America/El_Salvador', new Date('2026-12-11T15:30:00Z'))).toBe(5)
  })
})

describe('percentChange', () => {
  it('rounds, and has nothing to say against zero', () => {
    expect(percentChange(150, 100)).toBe(50)
    expect(percentChange(90, 120)).toBe(-25)
    expect(percentChange(10, 0)).toBeNull()
  })
})

describe('segments', () => {
  it('keeps colors by key, sorts by amount, and skips zeros', () => {
    const s = segments([
      { key: 'type:b', label: 'Card', amountMinor: 700 },
      { key: 'CASH', label: 'Cash', amountMinor: 300 },
      { key: 'type:z', label: 'Voucher', amountMinor: 0 },
    ])
    expect(s.map((p) => [p.label, p.slot, p.share])).toEqual([
      ['Card', 1, 70],
      ['Cash', 0, 30],
    ])
  })
  it('folds past six into Other', () => {
    const s = segments(
      Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, label: `P${i}`, amountMinor: 100 + i })),
    )
    expect(s).toHaveLength(6)
    expect(s.find((p) => p.key === 'other')?.amountMinor).toBe(100 + 101 + 102)
  })
})
