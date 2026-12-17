import { describe, expect, it } from 'vitest'
import { paymentDueAt, pickupOptions } from './pickup.js'

// Monday 2026-12-14, in El Salvador (UTC−6, no DST).
const tz = 'America/El_Salvador'
const local = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00-06:00`)
const store = {
  onlineOrders: true,
  onlineHours: [
    { day: 1, from: '07:00', until: '11:00' },
    { day: 1, from: '14:00', until: '17:00' },
    { day: 2, from: '07:00', until: '17:00' },
  ],
  onlinePrepMinutes: 15,
  onlineSlotMinutes: 30,
  timezone: tz,
}
const times = (slots: Date[]) =>
  slots.map((d) =>
    d.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }),
  )

describe('pickup options', () => {
  it('offers as soon as possible while open, and later times on the slot step', () => {
    const o = pickupOptions(store, local('10:07'))
    expect(o.asap).toBe(true)
    expect(times([o.asapReadyAt as Date])).toEqual(['10:22'])
    expect(times(o.slots)).toEqual(['10:30', '14:30', '15:00', '15:30', '16:00', '16:30'])
    expect(o.accepting).toBe(true)
  })

  it('takes orders for later before opening and between shifts, but not as soon as possible', () => {
    const early = pickupOptions(store, local('06:00'))
    expect(early.asap).toBe(false)
    expect(times(early.slots).slice(0, 3)).toEqual(['07:30', '08:00', '08:30'])
    const lunch = pickupOptions(store, local('12:00'))
    expect(lunch.asap).toBe(false)
    expect(times(lunch.slots)[0]).toBe('14:30')
  })

  it("stops as soon as possible when it can't be ready before closing", () => {
    const o = pickupOptions(store, local('16:50'))
    expect(o).toMatchObject({ asap: false, slots: [], accepting: false })
  })

  it('takes nothing when paused, without hours today, or after the last slot', () => {
    expect(pickupOptions({ ...store, onlineOrders: false }, local('10:00')).accepting).toBe(false)
    expect(pickupOptions(store, new Date('2026-12-13T10:00:00-06:00')).accepting).toBe(false)
    expect(pickupOptions(store, local('18:00')).accepting).toBe(false)
  })

  it('offers the next days within their hours, when the store takes orders ahead', () => {
    const o = pickupOptions({ ...store, onlineDaysAhead: 6 }, local('18:00'))
    expect(o.asap).toBe(false)
    expect(o.slots).toEqual([])
    // Tuesday has hours; Wednesday to Sunday don't; next Monday is 7 days away.
    expect(o.days.map((d) => d.date)).toEqual(['2026-12-15'])
    expect(times(o.days[0]?.slots ?? []).slice(0, 2)).toEqual(['07:30', '08:00'])
    expect(o.accepting).toBe(true)
    const week = pickupOptions({ ...store, onlineDaysAhead: 7 }, local('10:07'))
    expect(week.days.map((d) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-21'])
    expect(week.days[0]?.slots).toEqual(week.slots)
  })

  it('keeps local times across a change to daylight saving time', () => {
    const ny = {
      ...store,
      timezone: 'America/New_York',
      onlineHours: [{ day: 0, from: '09:00', until: '10:00' }],
      onlineDaysAhead: 1,
    }
    // Saturday 2026-03-07 noon EST; clocks go forward early on Sunday.
    const o = pickupOptions(ny, new Date('2026-03-07T12:00:00-05:00'))
    expect(o.days[0]?.date).toBe('2026-03-08')
    expect(o.days[0]?.slots[0]).toEqual(new Date('2026-03-08T09:30:00-04:00'))
  })
})

describe('payment due', () => {
  it('is 15 minutes, or 30 before a later pickup, never sooner than 15', () => {
    const placed = local('10:00')
    expect(paymentDueAt(placed, null)).toEqual(local('10:15'))
    expect(paymentDueAt(placed, local('15:00'))).toEqual(local('14:30'))
    expect(paymentDueAt(placed, local('10:30'))).toEqual(local('10:15'))
  })

  it('is within 24 hours for a pickup on a later day', () => {
    const placed = local('10:00')
    expect(paymentDueAt(placed, new Date('2026-12-15T09:00:00-06:00'))).toEqual(
      new Date('2026-12-15T08:30:00-06:00'),
    )
    expect(paymentDueAt(placed, new Date('2026-12-18T09:00:00-06:00'))).toEqual(
      new Date('2026-12-15T10:00:00-06:00'),
    )
  })
})
