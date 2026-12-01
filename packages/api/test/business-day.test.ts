import { describe, expect, it } from 'vitest'
import { businessDayEnd, businessDayOf, payPeriodOf, zonedTime } from '../src/lib/business-day.js'

describe('business days', () => {
  it('puts a late-night shift on the evening it started (non-UTC zone, 04:00 cut-off)', () => {
    // 01:30 on the 3rd in El Salvador (UTC-6) is 07:30Z: before the cut-off, so the 2nd.
    expect(businessDayOf(new Date('2026-12-03T07:30:00Z'), 'America/El_Salvador', 240)).toBe(
      '2026-12-02',
    )
    // 22:00 on the 2nd local.
    expect(businessDayOf(new Date('2026-12-03T04:00:00Z'), 'America/El_Salvador', 240)).toBe(
      '2026-12-02',
    )
    // 05:00 on the 3rd local: the new day.
    expect(businessDayOf(new Date('2026-12-03T11:00:00Z'), 'America/El_Salvador', 240)).toBe(
      '2026-12-03',
    )
  })

  it('converts local wall time to UTC, across DST', () => {
    expect(zonedTime('2026-12-03', 240, 'America/El_Salvador').toISOString()).toBe(
      '2026-12-03T10:00:00.000Z',
    )
    expect(zonedTime('2026-07-01', 0, 'Europe/Madrid').toISOString()).toBe(
      '2026-06-30T22:00:00.000Z',
    )
    expect(zonedTime('2026-01-15', 0, 'Europe/Madrid').toISOString()).toBe(
      '2026-01-14T23:00:00.000Z',
    )
    expect(businessDayEnd('2026-12-02', 'America/El_Salvador', 240).toISOString()).toBe(
      '2026-12-03T10:00:00.000Z',
    )
  })

  it('computes pay periods', () => {
    expect(payPeriodOf('2026-12-03', 'WEEKLY', '2026-01-05')).toEqual({
      start: '2026-11-30',
      end: '2026-12-06',
    })
    expect(payPeriodOf('2026-01-04', 'WEEKLY', '2026-01-05')).toEqual({
      start: '2025-12-29',
      end: '2026-01-04',
    })
    expect(payPeriodOf('2026-12-03', 'BIWEEKLY', '2026-01-05')).toEqual({
      start: '2026-11-23',
      end: '2026-12-06',
    })
    expect(payPeriodOf('2026-02-20', 'SEMI_MONTHLY', '2026-01-05')).toEqual({
      start: '2026-02-16',
      end: '2026-02-28',
    })
    expect(payPeriodOf('2026-02-15', 'SEMI_MONTHLY', '2026-01-05')).toEqual({
      start: '2026-02-01',
      end: '2026-02-15',
    })
  })
})
