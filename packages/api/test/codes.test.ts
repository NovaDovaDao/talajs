import { describe, expect, it } from 'vitest'
import { cafe } from './fixtures.js'

/** The café with an open order of 2 croissants (700) + a latte (450): 1150, 1245 with tax. */
async function setup() {
  const ctx = await cafe()
  const { api, store, ids } = ctx
  const open = async () =>
    (
      await api.post('/orders', {
        storeId: store.id,
        lines: [
          { variantId: ids.croissant, quantity: 2 },
          { variantId: ids.latte12, modifierIds: [ids.single] },
        ],
      })
    ).body
  const promo = async (body: Record<string, unknown>) => {
    const res = await api.post('/promotions', { name: 'Welcome', trigger: 'CODE', ...body })
    expect(res.status).toBe(201)
    return res.body
  }
  const apply = (orderId: string, code: string) => api.post(`/orders/${orderId}/codes`, { code })
  return { ...ctx, open, promo, apply }
}

describe('promo codes', () => {
  it('take a percentage off the order, once, and come off again', async () => {
    const { api, open, promo, apply } = await setup()
    const p = await promo({ code: 'welcome10', reward: { kind: 'percent_off', bps: 1000 } })
    expect(p).toMatchObject({ trigger: 'CODE', code: 'WELCOME10', maxRedemptions: null })
    const order = await open()

    const res = await apply(order.id, 'Welcome10')
    expect(res.status).toBe(200)
    expect(res.body.discounts).toMatchObject([
      {
        lineId: null,
        source: 'PROMOTION',
        promotionId: p.id,
        code: 'WELCOME10',
        kind: 'PERCENT',
        value: 1000,
        amountMinor: 115,
      },
    ])
    // 1035 + tax 85 (85.39).
    expect(res.body).toMatchObject({ discountMinor: 115, totalMinor: 1120 })

    const again = await apply(order.id, 'WELCOME10')
    expect(again.status).toBe(200)
    expect(again.body.discounts).toHaveLength(1)

    const removed = await api.del(`/orders/${order.id}/discounts/${res.body.discounts[0].id}`)
    expect(removed.status).toBe(200)
    expect(removed.body).toMatchObject({ discounts: [], totalMinor: 1245 })
  })

  it('say why they do not apply', async () => {
    const { open, promo, apply } = await setup()
    await promo({
      code: 'BIGSPEND',
      conditions: [{ kind: 'min_subtotal', minor: 2000 }],
      reward: { kind: 'amount_off', minor: 300 },
    })
    const order = await open()
    const unknown = await apply(order.id, 'NOPE')
    expect([unknown.status, unknown.body.error.message]).toEqual([
      404,
      "NOPE isn't a promo code here. Check the spelling.",
    ])
    const short = await apply(order.id, 'bigspend')
    expect(short.status).toBe(422)
    expect(short.body.error.details).toEqual({ reason: 'min_subtotal' })
  })

  it('take a percentage off chosen items, and give a free item for buying enough', async () => {
    const { api, open, promo, apply, croissant, ids } = await setup()
    await promo({
      code: 'PASTRY50',
      reward: { kind: 'percent_off', bps: 5000, target: { itemIds: [croissant.id] } },
    })
    await promo({
      name: 'Buy two, get one',
      code: 'THIRDFREE',
      conditions: [{ kind: 'contains', target: { variantIds: [ids.croissant] }, quantity: 2 }],
      reward: { kind: 'free_item', variantId: ids.croissant, quantity: 1 },
    })
    const order = await open()
    const half = (await apply(order.id, 'PASTRY50')).body
    expect(half.lines[0]).toMatchObject({ lineTotalMinor: 700, discountMinor: 350 })
    expect(half.lines[1]).toMatchObject({ discountMinor: 0 })

    // The croissants are already discounted by a promotion, so the free one is a new line, and
    // the two croissants already there are what qualifies.
    const free = await apply(order.id, 'THIRDFREE')
    expect(free.status).toBe(200)
    expect(free.body.lines).toHaveLength(3)
    expect(free.body.lines[2]).toMatchObject({ lineTotalMinor: 350, discountMinor: 350 })
    const freeDiscount = free.body.discounts.find((d: { code: string }) => d.code === 'THIRDFREE')
    const back = (await api.del(`/orders/${order.id}/discounts/${freeDiscount.id}`)).body
    expect(back.lines[2].voidedAt).not.toBeNull()
    expect(back.discounts).toHaveLength(1)
  })

  it('stop at their redemption limit, counting open orders, until one is voided', async () => {
    const { api, open, promo, apply } = await setup()
    await promo({ code: 'ONCE', maxRedemptions: 1, reward: { kind: 'amount_off', minor: 100 } })
    const first = await open()
    const second = await open()
    expect((await apply(first.id, 'ONCE')).status).toBe(200)
    const used = await apply(second.id, 'ONCE')
    expect([used.status, used.body.error.message]).toEqual([409, 'This code has been used up.'])
    expect((await api.post(`/orders/${first.id}/void`, { reason: 'Walked out' })).status).toBe(200)
    expect((await apply(second.id, 'ONCE')).status).toBe(200)
  })

  it('are unique, and only for code promotions', async () => {
    const { api, promo } = await setup()
    await promo({ code: 'SAME', reward: { kind: 'amount_off', minor: 100 } })
    const dup = await api.post('/promotions', {
      name: 'Other',
      trigger: 'CODE',
      code: 'same',
      reward: { kind: 'amount_off', minor: 100 },
    })
    expect(dup.status).toBe(409)
    const automaticWithCode = await api.post('/promotions', {
      name: 'Automatic',
      code: 'AUTO',
      reward: { kind: 'amount_off', minor: 100 },
    })
    expect(automaticWithCode.status).toBe(400)
  })
})
