import { describe, expect, it } from 'vitest'
import { scheduleLabel } from './promotions'

describe('scheduleLabel', () => {
  it('reads like a sign in the window', () => {
    expect(scheduleLabel({ days: [5, 1, 2, 3, 4], from: '15:00', to: '17:00' })).toBe(
      'Mon–Fri 15:00–17:00',
    )
    expect(scheduleLabel({ days: [0, 6], from: '10:00', to: '12:00' })).toBe('Sun, Sat 10:00–12:00')
    expect(scheduleLabel({ from: '22:00', to: '02:00' })).toBe('22:00–02:00')
    expect(scheduleLabel({ days: [0, 1, 2, 3, 4, 5, 6], from: '08:00', to: '09:00' })).toBe(
      '08:00–09:00',
    )
  })
})
