import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { today } from '../src/lib/business-day.js'
import { cafe } from './fixtures.js'
import { call, testDb } from './helpers.js'

const db = testDb(env)

/** The café with loyalty on (10 points per $1, 200 points = $1), a customer and a barista. */
async function setup(program: Record<string, unknown> = {}) {
  const ctx = await cafe()
  const { t, api, store, tax } = ctx
  const saved = await api.put('/loyalty', { active: true, ...program })
  expect(saved.status, JSON.stringify(saved.body)).toBe(200)
  const staff = t.as((await t.member('STAFF')).caller)
  const customer = async (name = 'Ada', extra: Record<string, unknown> = {}) =>
    (await api.post('/customers', { name, ...extra })).body
  const ada = await customer()
  /** Two open-price lines, 700 + 450 = 1150, tax 8.25% 95: 1245. */
  const open = async (customerId: string | null = ada.id) => {
    const res = await staff.post('/orders', {
      storeId: store.id,
      customerId,
      lines: [
        { name: 'Pastries', unitPriceMinor: 700, taxRateId: tax.id },
        { name: 'Latte', unitPriceMinor: 450, taxRateId: tax.id },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return res.body
  }
  const payAndComplete = async (order: { id: string; balanceDueMinor: number }) => {
    if (order.balanceDueMinor > 0) {
      const paid = await staff.post(`/orders/${order.id}/payments`, {
        method: 'CASH',
        amountMinor: order.balanceDueMinor,
      })
      expect(paid.status, JSON.stringify(paid.body)).toBe(201)
    }
    const done = await staff.post(`/orders/${order.id}/complete`, {})
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    return done.body
  }
  const sell = async (customerId: string | null = ada.id) => payAndComplete(await open(customerId))
  const points = async (customerId = ada.id) =>
    (await api.get(`/customers/${customerId}/loyalty`)).body
  return { ...ctx, staff, customer, ada, open, payAndComplete, sell, points }
}

describe('the loyalty program', () => {
  it('is off with the default rules until an owner saves it; only owners change it', async () => {
    const { t, api } = await cafe()
    expect((await api.get('/loyalty')).body).toEqual({
      active: false,
      pointsPerUnit: 10,
      redemptionRate: 200,
      minimumSpendMinor: 0,
      maxPointsPerOrder: 0,
      referrerBounty: 0,
      refereeWelcome: 0,
      tiers: [
        { minOrders: 3, multiplierBps: 11_000 },
        { minOrders: 10, multiplierBps: 12_500 },
      ],
      updatedAt: null,
    })
    const manager = t.as((await t.member('MANAGER')).caller)
    expect((await manager.put('/loyalty', { active: true })).status).toBe(403)
    const dup = await api.put('/loyalty', {
      tiers: [
        { minOrders: 3, multiplierBps: 11_000 },
        { minOrders: 3, multiplierBps: 12_000 },
      ],
    })
    expect(dup.status).toBe(400)
    const saved = await api.put('/loyalty', {
      active: true,
      tiers: [
        { minOrders: 5, multiplierBps: 15_000 },
        { minOrders: 2, multiplierBps: 12_000 },
      ],
    })
    expect(saved.body).toMatchObject({
      active: true,
      pointsPerUnit: 10,
      tiers: [
        { minOrders: 2, multiplierBps: 12_000 },
        { minOrders: 5, multiplierBps: 15_000 },
      ],
    })
    expect(saved.body.updatedAt).not.toBeNull()
  })
})

describe('earning points', () => {
  it('earns on completed orders with a customer, once, rounded down', async () => {
    const { sell, ada, points, api } = await setup()
    const order = await sell()
    // 1245 → 124 points.
    expect(order.loyalty).toEqual({ earned: 124, redeemed: 0 })
    expect(order.customer).toMatchObject({ id: ada.id, name: 'Ada', loyaltyPoints: 124 })
    expect((await api.get(`/customers/${ada.id}`)).body.loyaltyPoints).toBe(124)
    expect((await api.get('/customers')).body.data[0].loyaltyPoints).toBe(124)
    const mine = await points()
    expect(mine).toMatchObject({ balance: 124, lifetimePoints: 124, completedOrders: 1 })
    expect(mine.entries).toMatchObject([
      { kind: 'EARN', points: 124, orderId: order.id, orderNumber: order.number },
    ])

    const anonymous = await sell(null)
    expect(anonymous.loyalty).toBeNull()
    expect(anonymous.customer).toBeNull()
  })

  it('earns nothing while the program is off, or under the minimum spend; caps per order', async () => {
    const { api, sell, points } = await setup({ minimumSpendMinor: 1500 })
    expect((await sell()).loyalty).toBeNull()
    await api.put('/loyalty', { minimumSpendMinor: 0, maxPointsPerOrder: 50 })
    expect((await sell()).loyalty).toEqual({ earned: 50, redeemed: 0 })
    await api.put('/loyalty', { active: false })
    expect((await sell()).loyalty).toBeNull()
    expect((await points()).balance).toBe(50)
  })

  it('multiplies for regulars, by completed orders before this one', async () => {
    const { sell, points } = await setup()
    for (let i = 0; i < 3; i++) expect((await sell()).loyalty.earned).toBe(124)
    // The fourth order: 3 before it, 1.1× → 136 (136.95).
    expect((await sell()).loyalty.earned).toBe(136)
    expect((await points()).multiplierBps).toBe(11_000)
  })

  it('earns for orders completed offline, when they sync', async () => {
    const { api, t, store, ids, ada, points } = await setup()
    const created = await api.post('/terminals', { storeId: store.id, name: 'Front', code: 'T1' })
    const paired = await call(null, 'POST', '/v1/terminal/pair', {
      pairingCode: created.body.pairingCode,
    })
    const reg = t.as({ bearer: paired.body.token })
    const orderId = uuidv7()
    const m = (type: string, payload: unknown) => ({
      id: uuidv7(),
      clientTs: new Date().toISOString(),
      type,
      payload,
    })
    // Two croissants, 700 + tax 58: 758 → 75 points.
    const res = await reg.post('/sync/push', {
      mutations: [
        m('order.open', { orderId, number: 'T1-0001', customerId: ada.id }),
        m('order.add_lines', {
          orderId,
          lines: [
            {
              id: uuidv7(),
              variantId: ids.croissant,
              itemName: 'Croissant',
              variantName: 'Regular',
              unitPriceMinor: 350,
              quantity: 2,
              taxRateBps: 825,
            },
          ],
        }),
        m('order.pay', { orderId, paymentId: uuidv7(), method: 'CASH', amountMinor: 758 }),
        m('order.complete', { orderId }),
      ],
    })
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
      'APPLIED',
      'APPLIED',
      'APPLIED',
      'APPLIED',
    ])
    expect((await points()).balance).toBe(75)
  })
})

describe('spending points', () => {
  it("takes an amount off, rounding the points up, and won't go past the balance", async () => {
    const { staff, sell, open, points, payAndComplete } = await setup()
    await sell()
    await sell() // 248 points: worth $1.24
    const order = await open()
    const tooMuch = await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 125 })
    expect(tooMuch.status).toBe(422)
    expect(tooMuch.body.error.details).toMatchObject({ balance: 248, maxMinor: 124 })

    const id = uuidv7()
    const spent = await staff.post(`/orders/${order.id}/loyalty`, { id, amountMinor: 100 })
    expect(spent.status, JSON.stringify(spent.body)).toBe(201)
    expect(spent.body.discounts).toMatchObject([
      { id, source: 'LOYALTY', label: 'Points', lineId: null, amountMinor: 100 },
    ])
    expect(spent.body.loyalty).toEqual({ earned: 0, redeemed: 200 })
    expect(spent.body.customer.loyaltyPoints).toBe(48)
    // Discounts come off before tax: 1150 − 100 = 1050, tax 87 → 1137.
    expect(spent.body.totalMinor).toBe(1137)
    expect((await staff.post(`/orders/${order.id}/loyalty`, { id, amountMinor: 100 })).status).toBe(
      200,
    )

    // Earned on what was paid: 1137 → 113.
    const done = await payAndComplete(spent.body)
    expect(done.loyalty).toEqual({ earned: 113, redeemed: 200 })
    expect((await points()).balance).toBe(48 + 113)
  })

  it('gives the points back when the discount is removed or the order voided', async () => {
    const { staff, sell, open, points } = await setup()
    await sell()
    const order = await open()
    const spent = (await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 50 })).body
    expect((await points()).balance).toBe(24)
    const removed = await staff.del(`/orders/${order.id}/discounts/${spent.discounts[0].id}`)
    expect(removed.status).toBe(200)
    expect(removed.body.discounts).toEqual([])
    expect(removed.body.totalMinor).toBe(1245)
    expect((await points()).balance).toBe(124)

    await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 50 })
    expect((await points()).balance).toBe(24)
    expect((await staff.post(`/orders/${order.id}/void`, { reason: 'Left' })).status).toBe(200)
    const after = await points()
    expect(after.balance).toBe(124)
    expect(after.entries.map((e: { kind: string }) => e.kind)).toEqual([
      'RETURN',
      'REDEEM',
      'RETURN',
      'REDEEM',
      'EARN',
    ])
  })

  it('keeps only the points used when the discount ends up smaller', async () => {
    const { staff, sell, open, points, payAndComplete } = await setup()
    for (let i = 0; i < 3; i++) await sell() // 372 points
    const order = await open()
    // $1.80 off, 360 points. Then the latte (450) goes: the pastries are 700, so it still fits.
    const spent = (await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 180 })).body
    expect(spent.customer.loyaltyPoints).toBe(12)
    const voided = await staff.post(`/orders/${order.id}/lines/${order.lines[1].id}/void`, {
      reason: 'Changed mind',
    })
    expect(voided.status, JSON.stringify(voided.body)).toBe(200)
    expect(voided.body.discounts[0].amountMinor).toBe(180)
    // Nothing to give back: it all fit.
    const done = await payAndComplete(voided.body)
    expect(done.loyalty.redeemed).toBe(360)
    expect((await points()).balance).toBe(12 + done.loyalty.earned)
  })

  it('needs a customer and the program on, and the customer stays while points are spent', async () => {
    const { api, staff, sell, open, customer } = await setup()
    await sell()
    const nobody = await open(null)
    const res = await staff.post(`/orders/${nobody.id}/loyalty`, { amountMinor: 10 })
    expect([res.status, res.body.error.message]).toEqual([
      422,
      'Add the customer to the order first',
    ])

    const order = await open()
    await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 10 })
    const bob = await customer('Bob')
    const changed = await staff.patch(`/orders/${order.id}`, { customerId: bob.id })
    expect(changed.status).toBe(409)

    await api.put('/loyalty', { active: false })
    expect((await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 10 })).status).toBe(409)
  })

  it("can't spend the same points twice from two registers", async () => {
    const { staff, sell, open, points } = await setup()
    await sell() // 124 points: 62¢
    const [a, b] = [await open(), await open()]
    const results = await Promise.all([
      staff.post(`/orders/${a.id}/loyalty`, { amountMinor: 62 }),
      staff.post(`/orders/${b.id}/loyalty`, { amountMinor: 62 }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([201, 422])
    expect((await points()).balance).toBe(0)
  })
})

describe('refunds', () => {
  it('take points back in proportion, and can leave a balance below zero', async () => {
    const { api, sell, open, staff, points, payAndComplete } = await setup()
    const order = await sell()
    const refund = (amountMinor: number) =>
      api.post(`/orders/${order.id}/refunds`, {
        paymentId: order.payments[0].id,
        amountMinor,
        reason: 'Cold',
      })
    expect((await refund(500)).status).toBe(201)
    // 124 × 500 / 1245 = 49.
    expect((await points()).balance).toBe(75)

    // Spend what's left, then refund the rest: the balance goes below zero.
    const next = await open()
    const spent = (await staff.post(`/orders/${next.id}/loyalty`, { amountMinor: 37 })).body
    expect(spent.customer.loyaltyPoints).toBe(1)
    const refunded = await refund(745)
    expect(refunded.status).toBe(201)
    expect(refunded.body.loyalty).toEqual({ earned: 0, redeemed: 0 })
    expect((await points()).balance).toBe(1 - 75)
    expect((await points()).lifetimePoints).toBe(0)
    // A fully refunded order doesn't count towards tiers.
    expect((await points()).completedOrders).toBe(0)
    await payAndComplete(spent)
  })
})

describe('referrals', () => {
  it('give the welcome bonus and the referrer points on the first qualifying order only', async () => {
    const { api, customer, ada, sell, points } = await setup({
      referrerBounty: 500,
      refereeWelcome: 100,
      minimumSpendMinor: 1000,
    })
    const self = await api.patch(`/customers/${ada.id}`, { referredById: ada.id })
    expect(self.status).toBe(422)
    expect((await customer('Eve', { referredById: uuidv7() })).id).toBeUndefined()

    const bea = await customer('Bea', { referredById: ada.id })
    expect(bea.referredById).toBe(ada.id)
    const first = await sell(bea.id)
    expect(first.loyalty).toEqual({ earned: 224, redeemed: 0 })
    expect((await points(ada.id)).entries).toMatchObject([
      { kind: 'REFERRAL', points: 500, orderId: first.id },
    ])
    const second = await sell(bea.id)
    expect(second.loyalty).toEqual({ earned: 124, redeemed: 0 })
    expect((await points(ada.id)).balance).toBe(500)

    // A full refund of the first order takes back both.
    await api.post(`/orders/${first.id}/refunds`, {
      paymentId: first.payments[0].id,
      amountMinor: first.totalMinor,
      reason: 'Wrong order',
    })
    expect((await points(ada.id)).balance).toBe(0)
    expect((await points(bea.id)).balance).toBe(124)
  })
})

describe('adjustments', () => {
  it('managers add or take off points with a note', async () => {
    const { t, ada, staff, points } = await setup()
    const manager = t.as((await t.member('MANAGER')).caller)
    const path = `/customers/${ada.id}/loyalty/adjustments`
    expect((await staff.post(path, { points: 100, note: 'Sorry' })).status).toBe(403)
    expect((await manager.post(path, { points: 0, note: 'x' })).status).toBe(400)
    const id = uuidv7()
    const added = await manager.post(path, { id, points: 100, note: 'Sorry about the wait' })
    expect(added.status).toBe(201)
    expect(added.body.entries[0]).toMatchObject({
      id,
      kind: 'ADJUST',
      points: 100,
      note: 'Sorry about the wait',
      orderId: null,
    })
    expect(
      (await manager.post(path, { id, points: 100, note: 'Sorry about the wait' })).status,
    ).toBe(200)
    await manager.post(path, { points: -30, note: 'Typo' })
    expect((await points()).balance).toBe(70)
  })
})

describe('reports and events', () => {
  it('report points spent as their own discount line, and record loyalty.changed', async () => {
    const { api, staff, store, sell, open, payAndComplete, t } = await setup()
    await sell()
    const order = await open()
    await payAndComplete(
      (await staff.post(`/orders/${order.id}/loyalty`, { amountMinor: 50 })).body,
    )
    const day = today(store.timezone, 0)
    const report = await api.get(
      `/reports/sales?storeId=${store.id}&from=${day}&to=${day}&groupBy=discount`,
    )
    expect(report.status, JSON.stringify(report.body)).toBe(200)
    expect(report.body.rows).toMatchObject([
      { key: 'loyalty', label: 'Points', orders: 1, amountMinor: 50 },
    ])
    const events = await db.client.domainEvent.findMany({
      where: { tenantId: t.tenantId, type: 'loyalty.changed' },
    })
    // Earned, spent, earned.
    expect(events.length).toBe(3)
  })
})
