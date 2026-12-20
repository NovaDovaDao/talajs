import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { addDays, today } from '../src/lib/business-day.js'
import { cafe, farCutoff } from './fixtures.js'
import { testDb } from './helpers.js'

const db = testDb(env)

describe('overview', () => {
  it('shows today against last week, by hour, by day, busy hours, best sellers and payments', async () => {
    const { t, api, store, ids } = await cafe({ dayCutoffMinutes: farCutoff() })
    const sale = async (lines: unknown[], tipMinor = 0) => {
      const order = (await api.post('/orders', { storeId: store.id, lines })).body
      await api.post(`/orders/${order.id}/payments`, {
        method: 'CASH',
        amountMinor: order.totalMinor,
        tipMinor,
      })
      await api.post(`/orders/${order.id}/complete`, {})
      return order
    }
    const croissants = await sale([{ variantId: ids.croissant, quantity: 2 }], 100) // 758
    const latte = await sale([{ variantId: ids.latte12, modifierIds: [ids.single] }]) // 487
    // One sale moved to the same time a week ago: last week, a typical day, the busy hours.
    const old = await sale([{ variantId: ids.croissant }]) // 379
    await db.client
      .$executeRaw`UPDATE tala."order" SET completed_at = completed_at - interval '7 days 1 minute' WHERE id = ${old.id}::uuid`

    const staff = t.as((await t.member('STAFF')).caller)
    expect((await staff.get(`/reports/overview?storeId=${store.id}`)).status).toBe(403)
    const res = await api.get(`/reports/overview?storeId=${store.id}`)
    expect(res.status).toBe(200)
    const o = res.body
    const day = today(store.timezone, store.dayCutoffMinutes)
    const sales = croissants.totalMinor + latte.totalMinor
    expect(o).toMatchObject({ date: day, currency: 'USD' })
    expect(o.today).toEqual({ salesMinor: sales, orders: 2, tipMinor: 100 })
    expect(o.lastWeek).toEqual({ salesMinor: old.totalMinor, orders: 1, tipMinor: 0 })

    // Hours start at the cut-off hour; today's add up, and a typical day is last week's.
    expect(o.hours).toHaveLength(24)
    expect(o.hours[0].hour).toBe(Math.floor(store.dayCutoffMinutes / 60))
    expect(o.hours.reduce((s: number, h: { salesMinor: number }) => s + h.salesMinor, 0)).toBe(
      sales,
    )
    expect(o.hours.reduce((s: number, h: { typicalMinor: number }) => s + h.typicalMinor, 0)).toBe(
      old.totalMinor,
    )

    expect(o.days).toHaveLength(14)
    expect(o.days.at(-1)).toEqual({ date: day, salesMinor: sales, orders: 2 })
    expect(o.days.find((d: { date: string }) => d.date === addDays(day, -7)).orders).toBe(1)

    // A quarter of an order on average (one in four weeks), on last week's weekday.
    expect(o.busy).toEqual([
      expect.objectContaining({
        weekday: new Date(`${addDays(day, -7)}T00:00:00Z`).getUTCDay(),
        orders: 0.3,
      }),
    ])
    expect(o.topItems).toEqual([
      { name: 'Croissant', quantity: 2, amountMinor: 700 },
      { name: 'Latte', quantity: 1, amountMinor: 450 },
    ])
    expect(o.payments).toEqual([{ key: 'CASH', label: 'Cash', amountMinor: sales + 100 }])
  })
})
