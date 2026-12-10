import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { today } from '../src/lib/business-day.js'
import { cafe } from './fixtures.js'

/** `HH:MM` in a time zone, `offset` minutes from now. */
function clock(timeZone: string, offset: number) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + offset * 60_000))
}

type Line = { id: string; itemName: string; voidedAt: string | null; discountMinor: number }
const live = (order: { lines: Line[] }) => order.lines.filter((l) => !l.voidedAt)

describe('automatic promotions without a payment condition', () => {
  it('take a percentage off the target as the order is built, and follow its changes', async () => {
    const { api, store, ids, croissant } = await cafe()
    const promo = (
      await api.post('/promotions', {
        name: 'Pastry week',
        reward: { kind: 'percent_off', bps: 2000, target: { itemIds: [croissant.id] } },
      })
    ).body
    expect(promo).toMatchObject({ trigger: 'AUTOMATIC', conditions: [] })

    // A latte alone: nothing to take off.
    let order = (
      await api.post('/orders', {
        storeId: store.id,
        lines: [{ variantId: ids.latte12, modifierIds: [ids.single] }],
      })
    ).body
    expect(order.discounts).toEqual([])

    // Two croissants: 20% of 700 = 140 off.
    order = (
      await api.post(`/orders/${order.id}/lines`, {
        expectedVersion: order.version,
        lines: [{ variantId: ids.croissant, quantity: 2 }],
      })
    ).body
    expect(order.discounts).toMatchObject([
      { source: 'PROMOTION', promotionId: promo.id, label: 'Pastry week', amountMinor: 140 },
    ])
    expect(order.discountMinor).toBe(140)

    // Another line leaves the croissant discount as it was (no new rows).
    order = (
      await api.post(`/orders/${order.id}/lines`, {
        lines: [{ variantId: ids.latte16, modifierIds: [ids.single] }],
      })
    ).body
    expect(order.discounts).toHaveLength(1)

    // Voiding the croissants takes the discount off.
    const croissants = order.lines.find((l: Line) => l.itemName === 'Croissant').id
    order = (await api.post(`/orders/${order.id}/lines/${croissants}/void`, { reason: 'Gone' }))
      .body
    expect(order.discounts).toEqual([])
    expect(order.discountMinor).toBe(0)
  })

  it('add a free item once the order qualifies, and respect it being turned down', async () => {
    const { api, store, ids, latte } = await cafe()
    await api.post('/promotions', {
      name: 'Free croissant with 3 lattes',
      conditions: [{ kind: 'contains', target: { itemIds: [latte.id] }, quantity: 3 }],
      reward: { kind: 'free_item', variantId: ids.croissant },
    })
    const lattes = (quantity: number) => ({
      variantId: ids.latte12,
      quantity,
      modifierIds: [ids.single],
    })
    let order = (await api.post('/orders', { storeId: store.id, lines: [lattes(2)] })).body
    expect(live(order)).toHaveLength(1)

    order = (await api.post(`/orders/${order.id}/lines`, { lines: [lattes(1)] })).body
    const free = live(order).find((l) => l.itemName === 'Croissant')
    expect(free).toMatchObject({ discountMinor: 350 })
    expect(order.totalMinor).toBe(1461) // 3 × 450 = 1350 + tax 111 (8.25%); the croissant is free

    // Not three any more: the free croissant goes.
    const third = live(order).find((l) => l.itemName === 'Latte' && l.id !== order.lines[0].id)
    order = (await api.post(`/orders/${order.id}/lines/${third?.id}/void`, { reason: 'x' })).body
    expect(live(order).map((l) => l.itemName)).toEqual(['Latte'])
    expect(order.discounts).toEqual([])

    // Back to three, then the customer doesn't want the croissant: it stays off.
    order = (await api.post(`/orders/${order.id}/lines`, { lines: [lattes(1)] })).body
    const again = live(order).find((l) => l.itemName === 'Croissant')
    expect(again).toBeDefined()
    order = (await api.post(`/orders/${order.id}/lines/${again?.id}/void`, { reason: 'No thanks' }))
      .body
    order = (await api.post(`/orders/${order.id}/lines`, { lines: [lattes(1)] })).body
    expect(live(order).filter((l) => l.itemName === 'Croissant')).toEqual([])
  })

  it('apply only during their schedule, in the store time zone', async () => {
    const { api, store, ids } = await cafe()
    const tz = store.timezone
    const now = await api.post('/promotions', {
      name: 'Happy hour',
      conditions: [{ kind: 'schedule', from: clock(tz, -60), to: clock(tz, 60) }],
      reward: { kind: 'percent_off', bps: 5000 },
    })
    expect(now.status).toBe(201)
    await api.post('/promotions', {
      name: 'Later',
      priority: 10,
      conditions: [{ kind: 'schedule', from: clock(tz, 120), to: clock(tz, 180) }],
      reward: { kind: 'percent_off', bps: 9000 },
    })
    const order = (
      await api.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
    ).body
    expect(order.discounts).toMatchObject([{ label: 'Happy hour', amountMinor: 175 }])
  })

  it('stay as they are once a payment is under way', async () => {
    const { api, store, ids } = await cafe()
    const promo = (
      await api.post('/promotions', {
        name: '10% over 10',
        conditions: [{ kind: 'min_subtotal', minor: 1000 }],
        reward: { kind: 'percent_off', bps: 1000 },
      })
    ).body
    let order = (
      await api.post('/orders', {
        storeId: store.id,
        isTab: true,
        tabName: 'Ana',
        lines: [{ variantId: ids.croissant, quantity: 2 }],
      })
    ).body
    await api.post(`/orders/${order.id}/payments`, { method: 'CASH', amountMinor: 200 })
    order = (
      await api.post(`/orders/${order.id}/lines`, {
        lines: [{ variantId: ids.croissant, quantity: 2 }],
      })
    ).body
    // Over 10 now, but paying had already started.
    expect(order.subtotalMinor).toBe(1400)
    expect(order.discounts).toEqual([])
    expect((await api.get(`/promotions/${promo.id}`)).body.redemptions).toBe(0)
  })

  it('count uses: a full refund gives one back', async () => {
    const { api, store, ids } = await cafe()
    const promo = (
      await api.post('/promotions', {
        name: 'First customer',
        maxRedemptions: 1,
        reward: { kind: 'amount_off', minor: 100 },
      })
    ).body
    const sale = async () => {
      const order = (
        await api.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
      ).body
      const payment = uuidv7()
      await api.post(`/orders/${order.id}/payments`, {
        id: payment,
        method: 'CASH',
        amountMinor: order.totalMinor,
      })
      await api.post(`/orders/${order.id}/complete`, {})
      return { order, payment }
    }
    const first = await sale()
    expect(first.order.discounts).toMatchObject([{ promotionId: promo.id, amountMinor: 100 }])
    expect((await api.get(`/promotions/${promo.id}`)).body).toMatchObject({
      redemptions: 1,
      discountMinor: 100,
    })

    // Used up.
    const second = await sale()
    expect(second.order.discounts).toEqual([])

    // Refunded in full: the use comes back.
    const refund = await api.post(`/orders/${first.order.id}/refunds`, {
      paymentId: first.payment,
      amountMinor: first.order.totalMinor,
      reason: 'Wrong order',
    })
    expect(refund.status).toBe(201)
    expect((await api.get(`/promotions/${promo.id}`)).body.redemptions).toBe(0)
    expect((await sale()).order.discounts).toMatchObject([{ promotionId: promo.id }])

    // The sales report by discount: three orders had it, all completed (one later refunded).
    const day = today(store.timezone, 0)
    const report = await api.get(
      `/reports/sales?storeId=${store.id}&from=${day}&to=${day}&groupBy=discount`,
    )
    expect(report.status).toBe(200)
    expect(report.body.rows).toEqual([
      { key: `promotion:${promo.id}`, label: 'First customer', orders: 2, amountMinor: 200 },
    ])
  })
})
