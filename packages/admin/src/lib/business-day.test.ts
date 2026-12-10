import { describe, expect, it } from 'vitest'
import { businessToday } from './business-day'

describe('businessToday', () => {
  it('counts the hours before the cut-off as the day before', () => {
    const at = new Date('2026-03-10T07:30:00Z') // 03:30 in New York (EDT)
    expect(businessToday('America/New_York', 4 * 60, at)).toBe('2026-03-09')
    expect(businessToday('America/New_York', 0, at)).toBe('2026-03-10')
    expect(businessToday('UTC', 0, new Date('2026-03-10T00:00:00Z'))).toBe('2026-03-10')
  })
})
