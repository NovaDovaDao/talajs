import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { sweepPriceChanges } from '../src/index.js'
import { cafe } from './fixtures.js'
import { testDb } from './helpers.js'

describe('price changes', () => {
  it('apply now, recording the old prices, and registers see the new ones', async () => {
    const { api, ids, croissant } = await cafe()
    const res = await api.post('/price-changes', {
      name: 'New menu',
      changes: [
        { variantId: ids.latte12, priceMinor: 475 },
        { variantId: ids.croissant, priceMinor: 375 },
      ],
    })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      status: 'APPLIED',
      changes: [
        { variantId: ids.latte12, priceMinor: 475, fromMinor: 450 },
        { variantId: ids.croissant, priceMinor: 375, fromMinor: 350 },
      ],
    })
    const item = (await api.get(`/items/${croissant.id}`)).body
    expect(item.variants[0].priceMinor).toBe(375)
    const log = (await api.get('/audit-log')).body.data
    expect(log[0]).toMatchObject({
      action: 'price_change.applied',
      details: { summary: 'New menu: 2 prices changed' },
    })
  })

  it('wait for their time, apply once when the sweep runs, and can be canceled before', async () => {
    const { t, api, ids, croissant } = await cafe()
    const later = new Date(Date.now() + 3_600_000).toISOString()
    const scheduled = (
      await api.post('/price-changes', {
        effectiveAt: later,
        changes: [{ variantId: ids.croissant, priceMinor: 400 }],
      })
    ).body
    expect(scheduled).toMatchObject({ status: 'SCHEDULED', appliedAt: null })
    const other = (
      await api.post('/price-changes', {
        effectiveAt: later,
        changes: [{ variantId: ids.croissant, priceMinor: 999 }],
      })
    ).body
    expect((await api.del(`/price-changes/${other.id}`)).body.status).toBe('CANCELED')
    expect((await api.del(`/price-changes/${other.id}`)).status).toBe(409)

    // Its time comes.
    const db = testDb(env)
    try {
      await db.client.priceChange.updateMany({
        where: { tenantId: t.tenantId },
        data: { effectiveAt: new Date(Date.now() - 1000) },
      })
      await sweepPriceChanges(db)
      await sweepPriceChanges(db)
    } finally {
      await db.dispose()
    }
    const list = (await api.get('/price-changes')).body.data
    expect(list.map((c: { status: string }) => c.status)).toEqual(['CANCELED', 'APPLIED'])
    expect((await api.get(`/items/${croissant.id}`)).body.variants[0].priceMinor).toBe(400)
    expect((await api.del(`/price-changes/${scheduled.id}`)).status).toBe(409)
  })

  it('refuse variants that are not on the menu, and staff', async () => {
    const { t, api, ids } = await cafe()
    const bad = await api.post('/price-changes', {
      changes: [{ variantId: '0193a000-0000-7000-8000-000000000001', priceMinor: 100 }],
    })
    expect(bad.status).toBe(422)
    const staff = t.as((await t.member('STAFF')).caller)
    expect(
      (
        await staff.post('/price-changes', {
          changes: [{ variantId: ids.croissant, priceMinor: 1 }],
        })
      ).status,
    ).toBe(403)
  })
})
