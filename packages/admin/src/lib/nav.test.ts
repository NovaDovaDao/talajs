import { describe, expect, it } from 'vitest'
import { NAV, navMatches, visibleNav } from './nav'
import type { TenantSession } from './session'

const items = NAV.flatMap((g) => g.items)
const find = (to: string) => {
  const item = items.find((i) => i.to === to)
  if (!item) throw new Error(to)
  return item
}

describe('navMatches', () => {
  it('matches the label or the keywords, ignoring case and accents', () => {
    expect(navMatches(find('inventory'), 'STOCK')).toBe(true)
    expect(navMatches(find('promotions'), 'promo')).toBe(true)
    expect(navMatches(find('tax-rates'), 'IVÁ')).toBe(true)
    expect(navMatches(find('inventory'), 'payroll')).toBe(false)
    expect(navMatches(find('inventory'), '  ')).toBe(true)
  })
})

describe('the nav', () => {
  it('gives each page its own "g" key', () => {
    const keys = items.flatMap((i) => (i.key ? [i.key] : []))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('shows staff only what their role allows, and drops empty sections', () => {
    const staff = {
      can: (role: string) => role === 'STAFF',
      storeIds: [],
      staffProfileId: null,
      storeId: 's1',
      stores: [{ id: 's1', kitchenSince: null }],
    } as unknown as TenantSession
    const nav = visibleNav(staff, false)
    const shown = nav.flatMap((g) => g.items.map((i) => i.to))
    expect(shown).toContain('orders')
    expect(shown).not.toContain('kitchen')
    const kitchenOn = { ...staff, stores: [{ id: 's1', kitchenSince: '2026-12-11T10:00:00Z' }] }
    expect(
      visibleNav(kitchenOn as unknown as TenantSession, false).flatMap((g) =>
        g.items.map((i) => i.to),
      ),
    ).toContain('kitchen')
    expect(shown).not.toContain('timecards')
    expect(shown).not.toContain('my-hours')
    expect(nav.map((g) => g.label)).not.toContain('People')
  })
})
