import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { PaymentAdapter } from '../src/index.js'
import { cafe } from './fixtures.js'
import { call, createTestApp, testDb } from './helpers.js'

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
const db = testDb(env)

/** A fake "wallet" provider: the customer submits `{ ok: true }` to pay. */
let float = 10_00
const wallet: PaymentAdapter = {
  id: 'fake-wallet',
  label: 'Fake wallet',
  methods: ['CRYPTO'],
  async setup(settings, current) {
    if (typeof settings.address !== 'string') throw new Error('An address is required')
    return {
      config: { address: settings.address },
      externalAccountId: settings.address,
      ...(current ? {} : { secret: 'super-secret-key' }),
    }
  },
  async status(account) {
    const secret = await account.secret()
    if (secret !== 'super-secret-key') throw new Error('secret not decrypted')
    return float > 0
      ? { status: 'READY', details: { address: account.config.address, float } }
      : { status: 'NEEDS_FUNDS', message: 'Add funds', details: { float } }
  },
  checkout: {
    expiresInMinutes: 5,
    async view(payment, account) {
      return { payTo: account.config.address, amount: payment.amountMinor + payment.tipMinor }
    },
    async submit(payment, _account, data) {
      if (data.ok !== true) throw new Error('Signature rejected')
      return { status: 'SUCCESS', externalId: `tx-${payment.id}`, payer: '0xpayer', asset: 'USDC' }
    },
  },
  async refund(request) {
    if (request.amountMinor > float) {
      return {
        status: 'FAILED',
        failureReason: `Not enough in the refund wallet (has ${float}, needs ${request.amountMinor})`,
      }
    }
    float -= request.amountMinor
    return { status: 'SUCCESS', externalId: `refund-to-${request.payer}` }
  },
  actions: {
    async withdraw(_account, input) {
      if (input.all !== true) throw new Error('Not enough funds to withdraw that')
      const sent = float
      float = 0
      return { sent }
    },
  },
}

const app = createTestApp({ payments: [wallet], encryptionKey: KEY })

async function setup() {
  const ctx = await cafe({ target: app })
  const order = await ctx.api.post('/orders', {
    storeId: ctx.store.id,
    lines: [{ variantId: ctx.ids.croissant, quantity: 1, modifierIds: [] }],
  })
  // Payment accounts are unique per provider across businesses: a fresh address each time.
  const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
  const connect = () => ctx.api.put('/payment-modules/fake-wallet', { settings: { address } })
  return { ...ctx, order: order.body, address, connect }
}
const checkout = (method: string, token: string, body?: unknown) =>
  call(null, method, `/v1/checkout/${token}`, body, app)

describe('payment modules', () => {
  it('must be set up before taking payments, and keep secrets encrypted', async () => {
    const { api, order, t, address } = await setup()
    float = 10_00
    expect((await api.get('/payment-modules')).body.data).toMatchObject([
      { provider: 'fake-wallet', status: 'NOT_SET_UP', available: false },
    ])
    const early = await api.post(`/orders/${order.id}/payments`, {
      method: 'CRYPTO',
      amountMinor: order.totalMinor,
    })
    expect([early.status, early.body.error.code]).toEqual([409, 'payment_unavailable'])

    const staff = await t.member('STAFF')
    expect(
      (await t.as(staff.caller).put('/payment-modules/fake-wallet', { settings: { address } }))
        .status,
    ).toBe(403)
    const ready = await api.put('/payment-modules/fake-wallet', { settings: { address } })
    expect(ready.body).toMatchObject({
      status: 'READY',
      available: true,
      details: { address, float: 1000 },
    })
    const row = await db.client.paymentAccount.findFirst({ where: { tenantId: t.tenantId } })
    expect(row?.credentials).toMatch(/^v1\./)
    expect(row?.credentials).not.toContain('super-secret-key')
    // Staff can see whether it's available (for the register), without secrets.
    expect((await t.as(staff.caller).get('/payment-modules')).body.data[0].available).toBe(true)

    expect(
      (await api.put('/payment-modules/fake-wallet', { settings: {} })).body.error.message,
    ).toBe('An address is required')
    expect((await api.del('/payment-modules/fake-wallet')).body.status).toBe('DISABLED')
    expect(
      (
        await api.post(`/orders/${order.id}/payments`, {
          method: 'CRYPTO',
          amountMinor: order.totalMinor,
        })
      ).status,
    ).toBe(409)
  })
})

describe('customer checkout', () => {
  it('waits for the customer, then settles once', async () => {
    const { api, order, connect, address } = await setup()
    float = 10_00
    expect((await connect()).status).toBe(200)
    const created = await api.post(`/orders/${order.id}/payments`, {
      method: 'CRYPTO',
      amountMinor: order.totalMinor,
      tipMinor: 50,
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const payment = created.body.payments[0]
    expect(payment).toMatchObject({ status: 'PENDING', provider: 'fake-wallet' })
    expect(payment.checkoutToken).toMatch(/^[A-Za-z0-9_-]{32}$/)
    // The whole link, at the default /pay on the API's own host.
    expect(payment.checkoutUrl).toBe(`http://localhost/pay/${payment.checkoutToken}`)
    // The amount is reserved: no second payment beyond the balance.
    expect(
      (await api.post(`/orders/${order.id}/payments`, { method: 'CASH', amountMinor: 1 })).status,
    ).toBe(422)

    const view = await checkout('GET', payment.checkoutToken)
    expect(view.body).toMatchObject({
      businessName: 'Test Café',
      status: 'PENDING',
      totalMinor: order.totalMinor + 50,
      data: { payTo: address, amount: order.totalMinor + 50 },
    })
    const rejected = await checkout('POST', payment.checkoutToken, { data: { ok: false } })
    expect([rejected.status, rejected.body.error.message]).toEqual([400, 'Signature rejected'])

    const paid = await checkout('POST', payment.checkoutToken, { data: { ok: true } })
    expect(paid.body.status).toBe('SUCCESS')
    const after = (await api.get(`/orders/${order.id}`)).body
    expect(after.payments[0]).toMatchObject({
      status: 'SUCCESS',
      payer: '0xpayer',
      externalId: `tx-${payment.id}`,
      asset: 'USDC',
    })
    expect(after.tipMinor).toBe(50)
    // A second submission doesn't pay twice.
    expect(
      (await checkout('POST', payment.checkoutToken, { data: { ok: true } })).body.status,
    ).toBe('SUCCESS')
    expect((await checkout('GET', 'x'.repeat(32))).status).toBe(404)
  })

  it('expires, can be canceled, and frees the balance', async () => {
    const { api, order, connect } = await setup()
    float = 10_00
    await connect()
    const first = (
      await api.post(`/orders/${order.id}/payments`, {
        method: 'CRYPTO',
        amountMinor: order.totalMinor,
      })
    ).body.payments[0]
    const canceled = await api.post(`/orders/${order.id}/payments/${first.id}/cancel`)
    expect(canceled.body.payments[0].status).toBe('CANCELED')
    expect((await checkout('POST', first.checkoutToken, { data: { ok: true } })).status).toBe(409)

    const second = (
      await api.post(`/orders/${order.id}/payments`, {
        method: 'CRYPTO',
        amountMinor: order.totalMinor,
      })
    ).body.payments.find((p: { status: string }) => p.status === 'PENDING')
    await db.client.payment.update({
      where: { id: second.id },
      data: { expiresAt: new Date(Date.now() - 1) },
    })
    expect((await checkout('GET', second.checkoutToken)).body.status).toBe('CANCELED')
    expect(
      (
        await api.post(`/orders/${order.id}/payments`, {
          method: 'CASH',
          amountMinor: order.totalMinor,
        })
      ).status,
    ).toBe(201)
  })

  it('refunds from the float, and says when the float is short', async () => {
    const { api, order, connect } = await setup()
    float = 10_00
    await connect()
    const p = (
      await api.post(`/orders/${order.id}/payments`, {
        method: 'CRYPTO',
        amountMinor: order.totalMinor,
      })
    ).body.payments[0]
    await checkout('POST', p.checkoutToken, { data: { ok: true } })
    float = 1
    const short = await api.post(`/orders/${order.id}/refunds`, {
      paymentId: p.id,
      amountMinor: 100,
      reason: 'Cold',
    })
    const failed = short.body.refunds.at(-1)
    expect(failed).toMatchObject({
      status: 'FAILED',
      failureReason: 'Not enough in the refund wallet (has 1, needs 100)',
    })
    float = 10_00
    const ok = await api.post(`/orders/${order.id}/refunds`, {
      paymentId: p.id,
      amountMinor: 100,
      reason: 'Cold',
    })
    expect(ok.body.refunds.at(-1)).toMatchObject({
      status: 'SUCCESS',
      externalId: 'refund-to-0xpayer',
    })

    const bad = await api.post('/payment-modules/fake-wallet/actions/withdraw', { input: {} })
    expect([bad.status, bad.body.error.message]).toEqual([409, 'Not enough funds to withdraw that'])
    const out = await api.post('/payment-modules/fake-wallet/actions/withdraw', {
      input: { all: true },
    })
    expect(out.body).toMatchObject({ result: { sent: 900 }, module: { status: 'NEEDS_FUNDS' } })
  })
})

describe('checkout page address', () => {
  const pendingWith = async (target: typeof app) => {
    const ctx = await cafe({ target })
    const order = (
      await ctx.api.post('/orders', {
        storeId: ctx.store.id,
        lines: [{ variantId: ctx.ids.croissant, quantity: 1, modifierIds: [] }],
      })
    ).body
    const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
    await ctx.api.put('/payment-modules/fake-wallet', { settings: { address } })
    const created = await ctx.api.post(`/orders/${order.id}/payments`, {
      method: 'CRYPTO',
      amountMinor: order.totalMinor,
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    return created.body.payments[0] as { checkoutToken: string; checkoutUrl: string }
  }

  it('uses a configured path on the same host', async () => {
    float = 10_00
    const target = createTestApp({
      payments: [wallet],
      encryptionKey: KEY,
      checkout: { url: '/gw/' },
    })
    const p = await pendingWith(target)
    expect(p.checkoutUrl).toBe(`http://localhost/gw/${p.checkoutToken}`)
  })

  it('uses a configured host', async () => {
    float = 10_00
    const target = createTestApp({
      payments: [wallet],
      encryptionKey: KEY,
      checkout: { url: () => 'https://pay.example.cafe' },
    })
    const p = await pendingWith(target)
    expect(p.checkoutUrl).toBe(`https://pay.example.cafe/${p.checkoutToken}`)
  })
})
