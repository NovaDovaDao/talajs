import { describe, expect, it } from 'vitest'
import type { PaymentAdapter } from '../src/index.js'
import { cafe } from './fixtures.js'
import { call, createTestApp } from './helpers.js'

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)))

/** A fake USDC-style module: the customer pays on their phone by submitting `{ ok: true }`. */
const wallet: PaymentAdapter = {
  id: 'fake-usdc',
  label: 'Fake USDC',
  methods: ['CRYPTO'],
  async setup(settings, current) {
    return {
      config: { address: settings.address },
      externalAccountId: String(settings.address),
      ...(current ? {} : { secret: 'key' }),
    }
  },
  async status() {
    return { status: 'READY' }
  },
  checkout: {
    expiresInMinutes: 5,
    async view(payment) {
      return { amount: payment.amountMinor + payment.tipMinor }
    },
    async submit(payment, _account, data) {
      if (data.ok !== true) throw new Error('Signature rejected')
      return { status: 'SUCCESS', externalId: `tx-${payment.id}`, payer: '0xpayer', asset: 'USDC' }
    },
  },
}
const app = createTestApp({ payments: [wallet], encryptionKey: KEY })
const checkout = (token: string, body: unknown) =>
  call(null, 'POST', `/v1/checkout/${token}`, body, app)

const usdc = { method: 'CRYPTO', provider: 'fake-usdc' }

/** The café, with an espresso ($2.00, taxed), USDC set up, and the promotion. */
async function setup() {
  const ctx = await cafe({ target: app })
  const { api, tax } = ctx
  const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
  await api.put('/payment-modules/fake-usdc', { settings: { address } })
  const espresso = (
    await api.post('/items', {
      name: 'Espresso',
      taxRateId: tax.id,
      variants: [{ name: 'Single', priceMinor: 200 }],
    })
  ).body
  const espressoId = espresso.variants[0].id as string
  const promo = await api.post('/promotions', {
    name: 'Free espresso with USDC',
    conditions: [{ kind: 'payment', ...usdc }],
    reward: { kind: 'free_item', variantId: espressoId },
  })
  expect(promo.status).toBe(201)
  const open = async (lines: { variantId: string; quantity?: number }[]) =>
    (await api.post('/orders', { storeId: ctx.store.id, lines })).body
  return { ...ctx, espressoId, promo: promo.body, open }
}

describe('promotions', () => {
  it('are set up by managers, for things that can be given and paid that way', async () => {
    const { api, t, ids, espressoId, promo } = await setup()
    expect(promo).toMatchObject({
      name: 'Free espresso with USDC',
      reward: { kind: 'free_item', variantId: espressoId, quantity: 1 },
      storeIds: null,
      status: 'ACTIVE',
      redemptions: 0,
    })
    const body = {
      name: 'x',
      conditions: [{ kind: 'payment', ...usdc }],
      reward: { kind: 'free_item', variantId: espressoId },
    }
    const staff = t.as((await t.member('STAFF')).caller)
    expect((await staff.post('/promotions', body)).status).toBe(403)
    expect((await staff.get('/promotions')).status).toBe(200)

    // Malformed requests are 400; well-formed ones that can't work here are 422.
    const refused = async (b: unknown, status = 422) => {
      const res = await api.post('/promotions', b)
      expect(res.status).toBe(status)
      return JSON.stringify(res.body.error)
    }
    const two = { kind: 'payment', method: 'CRYPTO', provider: 'usdc-base' }
    expect(await refused({ ...body, conditions: [two, two] }, 400)).toMatch(/one payment/)
    expect(
      await refused({
        ...body,
        conditions: [{ kind: 'payment', method: 'CRYPTO', provider: 'x' }],
      }),
    ).toMatch(/isn't a payment module/)
    // The latte needs a choice of shots, so it can't be given away as it is.
    expect(
      await refused({ ...body, reward: { kind: 'free_item', variantId: ids.latte12 } }),
    ).toMatch(/needs a choice from .{0,3}Shots/)
    expect(
      await refused(
        { ...body, startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-09T00:00:00Z' },
        400,
      ),
    ).toMatch(/end must be after/)

    const paused = await api.patch(`/promotions/${promo.id}`, { status: 'PAUSED' })
    expect(paused.body.status).toBe('PAUSED')
    expect((await api.get('/promotions')).body.data).toHaveLength(1)
  })

  it('add a free espresso when the whole balance is paid with USDC, before the customer pays', async () => {
    const { api, ids, open, espressoId, promo } = await setup()
    const order = await open([{ variantId: ids.croissant }]) // 350 + 29 tax
    expect(order.totalMinor).toBe(379)

    const cash = await api.post(`/orders/${order.id}/payment-preview`, { method: 'CASH' })
    expect(cash.body).toEqual({ promotions: [], totalMinor: 379, balanceDueMinor: 379 })
    const preview = await api.post(`/orders/${order.id}/payment-preview`, usdc)
    expect(preview.body).toEqual({
      promotions: [{ id: promo.id, name: 'Free espresso with USDC', discountMinor: 200 }],
      totalMinor: 379,
      balanceDueMinor: 379,
    })
    // The preview changed nothing.
    expect((await api.get(`/orders/${order.id}`)).body.lines).toHaveLength(1)

    const res = await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 379 })
    expect(res.status).toBe(201)
    const paying = res.body
    expect(paying.lines).toHaveLength(2)
    expect(paying.lines[1]).toMatchObject({
      variantId: espressoId,
      itemName: 'Espresso',
      unitPriceMinor: 200,
      lineTotalMinor: 200,
      discountMinor: 200,
    })
    expect(paying.discounts).toMatchObject([
      {
        lineId: paying.lines[1].id,
        source: 'PROMOTION',
        promotionId: promo.id,
        paymentId: paying.payments[0].id,
        label: 'Free espresso with USDC',
        amountMinor: 200,
        addedLine: true,
      },
    ])
    expect(paying).toMatchObject({ discountMinor: 200, totalMinor: 379, taxMinor: 29 })
    expect(paying.payments[0]).toMatchObject({ status: 'PENDING', amountMinor: 379 })

    const paid = await checkout(paying.payments[0].checkoutToken, { data: { ok: true } })
    expect(paid.body.status).toBe('SUCCESS')
    const done = await api.post(`/orders/${order.id}/complete`, {})
    expect(done.body).toMatchObject({ status: 'COMPLETED', totalMinor: 379, discountMinor: 200 })
    expect((await api.get(`/promotions/${promo.id}`)).body.redemptions).toBe(1)
  })

  it('come off again if the payment is canceled, and back on for the next try', async () => {
    const { api, ids, open } = await setup()
    const order = await open([{ variantId: ids.croissant }])
    const first = (await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 379 }))
      .body
    const canceled = (await api.post(`/orders/${order.id}/payments/${first.payments[0].id}/cancel`))
      .body
    expect(canceled.discounts).toEqual([])
    expect(canceled.lines[1]).toMatchObject({ voidReason: 'Payment canceled', discountMinor: 0 })
    expect(canceled).toMatchObject({ totalMinor: 379, discountMinor: 0, balanceDueMinor: 379 })

    const second = (await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 379 }))
      .body
    expect(second.discounts).toHaveLength(1)
    expect(second.lines.filter((l: { voidedAt: string | null }) => !l.voidedAt)).toHaveLength(2)
  })

  it('discount an espresso already in the cart, and the payment is for the reduced balance', async () => {
    const { api, ids, open, espressoId } = await setup()
    // 350 + 200 = 550, tax 45 → 595. With the espresso free: 350 + 29 → 379.
    const order = await open([{ variantId: ids.croissant }, { variantId: espressoId }])
    expect(order.totalMinor).toBe(595)
    const preview = (await api.post(`/orders/${order.id}/payment-preview`, usdc)).body
    expect(preview).toMatchObject({ totalMinor: 379, balanceDueMinor: 379 })

    const paying = (await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 595 }))
      .body
    expect(paying.lines).toHaveLength(2)
    expect(paying.discounts).toMatchObject([
      { lineId: paying.lines[1].id, amountMinor: 200, addedLine: false },
    ])
    expect(paying).toMatchObject({ totalMinor: 379, balanceDueMinor: 379 })
    expect(paying.payments[0].amountMinor).toBe(379)
  })

  it("don't apply to part payments, other ways of paying, or an order of only the reward", async () => {
    const { api, ids, open, espressoId } = await setup()
    const order = await open([{ variantId: ids.croissant }])
    const part = (await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 100 }))
      .body
    expect(part.discounts).toEqual([])
    expect(part.payments[0].amountMinor).toBe(100)
    // A second payment can't qualify either: the first one is already on the order.
    expect((await api.post(`/orders/${order.id}/payment-preview`, usdc)).body.promotions).toEqual(
      [],
    )

    const cash = await open([{ variantId: ids.croissant }])
    const byCash = (
      await api.post(`/orders/${cash.id}/payments`, { method: 'CASH', amountMinor: 379 })
    ).body
    expect(byCash.discounts).toEqual([])

    const only = await open([{ variantId: espressoId }])
    const res = await api.post(`/orders/${only.id}/payments`, {
      ...usdc,
      amountMinor: only.totalMinor,
    })
    expect(res.body.discounts).toEqual([])
    expect(res.body.payments[0].amountMinor).toBe(217)
  })

  it('stay when a manager confirms the payment by hand', async () => {
    const { api, ids, open } = await setup()
    const order = await open([{ variantId: ids.croissant }])
    const paying = (await api.post(`/orders/${order.id}/payments`, { ...usdc, amountMinor: 379 }))
      .body
    const confirmed = await api.post(
      `/orders/${order.id}/payments/${paying.payments[0].id}/confirm-by-hand`,
      { reference: '0xabc' },
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.discounts).toHaveLength(1)
    const recorded = confirmed.body.payments.find((p: { status: string }) => p.status === 'SUCCESS')
    expect(recorded.amountMinor).toBe(379)
    expect(confirmed.body.discounts[0].paymentId).toBe(recorded.id)
    expect(confirmed.body.balanceDueMinor).toBe(0)
  })

  it('skip a paused or archived promotion', async () => {
    const { api, ids, open, promo } = await setup()
    await api.patch(`/promotions/${promo.id}`, { status: 'PAUSED' })
    const order = await open([{ variantId: ids.croissant }])
    expect((await api.post(`/orders/${order.id}/payment-preview`, usdc)).body.promotions).toEqual(
      [],
    )
    await api.patch(`/promotions/${promo.id}`, { status: 'ACTIVE' })
    await api.del(`/promotions/${promo.id}`)
    expect((await api.post(`/orders/${order.id}/payment-preview`, usdc)).body.promotions).toEqual(
      [],
    )
  })
})
