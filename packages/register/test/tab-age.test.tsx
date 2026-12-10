import { describe, expect, it } from 'vitest'
import { tabAge } from '../src/tab-age'

const now = new Date('2026-12-10T20:00:00Z')
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)

describe('tabAge', () => {
  it('counts minutes, hours and days', () => {
    expect(tabAge(ago(25), now)).toEqual({ label: '25 min', level: 'ok' })
    expect(tabAge(ago(125), now)).toEqual({ label: '2 h 5 min', level: 'ok' })
    expect(tabAge(ago(180), now)).toEqual({ label: '3 h', level: 'long' })
    expect(tabAge(ago(13 * 60), now)).toEqual({ label: '13 h', level: 'stale' })
    expect(tabAge(ago(50 * 60), now)).toEqual({ label: '2 days', level: 'stale' })
  })
})
