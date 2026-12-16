import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import {
  createTalaConsumer,
  type EmailMessage,
  type PaymentAdapter,
  type QueueMessage,
  sweepOnlineOrders,
} from '../src/index.js'
import { cafe } from './fixtures.js'
import { call, createTestApp, testDb } from './helpers.js'

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)))
const db = testDb(env)

/** A checkout the customer completes by submitting `{ ok: true }`; refunds always go through. */
const wallet: PaymentAdapter = {
  id: 'fake-wallet',
  label: 'Fake wallet',
  checkoutHint: 'Pay from your wallet',
  methods: ['CRYPTO'],
  async setup(settings) {
    return { config: { address: settings.address }, externalAccountId: String(settings.address) }
  },
  checkout: {
    async view(payment) {
      return { amount: payment.amountMinor }
    },
    async submit(payment, _account, data) {
      if (data.ok !== true) return { status: 'FAILED', failureReason: 'Declined' }
      return { status: 'SUCCESS', externalId: `tx-${payment.id}`, payer: '0xpayer' }
    },
  },
  async refund(request) {
    return { status: 'SUCCESS', externalId: `refund-${request.refundId}` }
  },
}
/** Charges at once: not a way to pay online. */
const terminal: PaymentAdapter = {
  id: 'fake-terminal',
  methods: ['CARD'],
  async charge() {
    return { status: 'SUCCESS' }
  },
}
const app = createTestApp({ payments: [wallet, terminal], encryptionKey: KEY })
const services = { payments: [wallet, terminal], encryptionKey: KEY }

/** A fixed-offset zone where it's around noon now, so the hours below are open. */
function noonZone() {
  const offset = 12 - new Date().getUTCHours()
  if (offset === 0) return 'Etc/GMT'
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`
}
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: '06:00', until: '22:00' }))

/** Each test shops from its own address, so the per-address rate limits don't add up. */
let ip = '203.0.113.1'
const shop = (key: string | null, method: string, path: string, body?: unknown) =>
  app.request(
    `/v1/shop${path}`,
    {
      method,
      headers: {
        'cf-connecting-ip': ip,
        ...(key ? { 'x-tala-key': key } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
const shopJson = async (key: string | null, method: string, path: string, body?: unknown) => {
  const res = await shop(key, method, path, body)
  return { status: res.status, body: (await res.json()) as any, headers: res.headers }
}

async function setup({ allItems = false, connect = true, open = true } = {}) {
  ip = `198.51.100.${Math.floor(Math.random() * 250)}-${uuidv7()}`
  const ctx = await cafe({ target: app })
  const { api, store, croissant } = ctx
  await api.patch(`/stores/${store.id}`, {
    timezone: noonZone(),
    onlineOrders: open,
    onlineHours: EVERY_DAY,
    kitchenScreen: true,
  })
  if (connect) {
    const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
    const r = await api.put('/payment-modules/fake-wallet', { settings: { address } })
    expect(r.status).toBe(200)
  }
  const channel = (
    await api.post('/channels', { name: 'Website', allItems, itemIds: [croissant.id] })
  ).body
  const key: string = channel.publishableKey
  const place = (body: Record<string, unknown> = {}) =>
    shopJson(key, 'POST', '/orders', {
      storeId: store.id,
      lines: [{ variantId: ctx.ids.croissant, quantity: 2 }],
      contact: { email: 'Ada@Example.com', name: 'Ada' },
      pickupAt: null,
      ...body,
    })
  const pay = async (token: string) => {
    const r = await shopJson(null, 'POST', `/orders/${token}/pay`, { provider: 'fake-wallet' })
    expect(r.status).toBe(200)
    return r.body as { checkoutUrl: string; order: any }
  }
  const submit = (checkoutUrl: string, ok = true) =>
    call(null, 'POST', `/v1/checkout/${checkoutUrl.split('/').at(-1)}`, { data: { ok } }, app)
  const events = async (orderId: string) =>
    (await db.client.domainEvent.findMany({ where: { orderId }, orderBy: { id: 'asc' } })).map(
      (e) => e.type,
    )
  return { ...ctx, channel, key, place, pay, submit, events }
}

describe('channels', () => {
  it('are managed by managers, with a publishable key', async () => {
    const { t, api, channel, key } = await setup()
    expect(key).toMatch(/^pk_[A-Za-z0-9_-]{32}$/)
    expect(channel).toMatchObject({ name: 'Website', allItems: false })
    expect(channel.itemIds).toHaveLength(1)

    const staff = t.as((await t.member('STAFF')).caller)
    expect((await staff.post('/channels', { name: 'Partner' })).status).toBe(403)
    expect((await staff.get('/channels')).body.data).toHaveLength(1)

    const bad = await api.patch(`/channels/${channel.id}`, { itemIds: [uuidv7()] })
    expect(bad.status).toBe(422)

    const rotated = (await api.post(`/channels/${channel.id}/rotate-key`)).body
    expect(rotated.publishableKey).not.toBe(key)
    expect((await shop(key, 'GET', '/stores/main/menu')).status).toBe(401)
    expect((await shop(rotated.publishableKey, 'GET', '/stores/main/menu')).status).toBe(200)

    await api.del(`/channels/${channel.id}`)
    expect((await shop(rotated.publishableKey, 'GET', '/stores/main/menu')).status).toBe(401)
  })

  it('sell their allow list, or every item', async () => {
    const { api, store, channel, key, croissant, latte } = await setup()
    const menu = await shopJson(key, 'GET', '/stores/main/menu')
    expect(menu.status).toBe(200)
    expect(menu.body.items.map((i: { name: string }) => i.name)).toEqual(['Croissant'])
    expect(menu.body.modifierGroups).toEqual([])

    await api.patch(`/channels/${channel.id}`, { allItems: true })
    const all = (await shopJson(key, 'GET', `/stores/${store.id}/menu`)).body
    expect(all.items.map((i: { name: string }) => i.name)).toEqual(['Croissant', 'Latte'])
    expect(all.modifierGroups.map((g: { name: string }) => g.name).sort()).toEqual([
      'Milk',
      'Shots',
    ])
    expect(all.items[1]).toMatchObject({
      id: latte.id,
      variants: [
        { name: '12oz', priceMinor: 450 },
        { name: '16oz', priceMinor: 525 },
      ],
    })

    // Off at the store: not on the menu.
    await api.put(`/stores/${store.id}/items/${croissant.id}`, { available: false })
    const after = (await shopJson(key, 'GET', '/stores/main/menu')).body
    expect(after.items.map((i: { name: string }) => i.name)).toEqual(['Latte'])
  })

  it('need a valid key, and answer any website', async () => {
    const { key } = await setup()
    expect((await shop(null, 'GET', '/stores/main/menu')).status).toBe(401)
    expect((await shop('pk_nope', 'GET', '/stores/main/menu')).status).toBe(401)
    expect((await shop(key, 'GET', '/stores/nowhere/menu')).status).toBe(404)
    const query = await app.request(`/v1/shop/stores/main/menu?key=${key}`, {}, env)
    expect(query.status).toBe(200)
    expect(query.headers.get('access-control-allow-origin')).toBe('*')

    const preflight = await app.request(
      '/v1/shop/orders',
      {
        method: 'OPTIONS',
        headers: {
          origin: 'https://cafe.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-tala-key',
        },
      },
      env,
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-tala-key')
  })
})

describe('the menu', () => {
  it('says when orders are not taken', async () => {
    const paused = await setup({ open: false })
    const a = (await shopJson(paused.key, 'GET', '/stores/main/menu')).body
    expect(a).toMatchObject({ accepting: false, asap: false, slots: [] })
    expect(a.message).toMatch(/not taking online orders/)

    const unpaid = await setup({ connect: false })
    const b = (await shopJson(unpaid.key, 'GET', '/stores/main/menu')).body
    expect(b).toMatchObject({ accepting: false, payments: [] })
    expect(b.message).toMatch(/payment/)
  })

  it('offers pickup now or later today, and the ways to pay online', async () => {
    const { key } = await setup()
    const menu = (await shopJson(key, 'GET', '/stores/main/menu')).body
    expect(menu).toMatchObject({ accepting: true, message: null, asap: true, prepMinutes: 15 })
    expect(menu.slots.length).toBeGreaterThan(0)
    // The card terminal charges at the counter: not offered online.
    expect(menu.payments).toEqual([{ provider: 'fake-wallet', label: 'Fake wallet', hint: null }])
  })
})

describe('online orders', () => {
  it('are placed, paid, made and picked up', async () => {
    const s = await setup()
    const { api, store, croissants, onHand, place, pay, submit, events } = s
    const placed = await place()
    expect(placed.status).toBe(201)
    const order = placed.body
    expect(order).toMatchObject({
      fulfillment: 'AWAITING_PAYMENT',
      pickupAt: null,
      contactName: 'Ada',
      paidMinor: 0,
      checkoutUrl: null,
      payments: [{ provider: 'fake-wallet' }],
    })
    // Priced by Tala: 2 × 3.50 + 8.25% tax.
    expect([order.totalMinor, order.balanceDueMinor]).toEqual([758, 758])
    expect(order.statusUrl).toMatch(new RegExp(`/pay/order/${order.statusToken}$`))
    const due = new Date(order.paymentDueAt).getTime() - new Date(order.placedAt).getTime()
    expect(due).toBe(15 * 60_000)
    expect(await onHand(croissants.id)).toBe(3)

    // The business sees it, with the contact; the kitchen doesn't until it's paid.
    const staffView = (await api.get(`/orders/${order.id}`)).body
    expect(staffView).toMatchObject({
      source: 'ONLINE',
      fulfillment: 'AWAITING_PAYMENT',
      contactEmail: 'ada@example.com',
    })
    expect(staffView.customerId).toBeTruthy()
    const kitchen = () => api.get(`/kitchen?storeId=${store.id}`)
    expect((await kitchen()).body.tickets).toEqual([])
    expect((await api.post(`/orders/${order.id}/ready`, {})).body.error.message).toMatch(
      /isn't paid yet/,
    )

    const { checkoutUrl } = await pay(order.statusToken)
    expect(checkoutUrl).toMatch(/\/pay\//)
    const status = (await shopJson(null, 'GET', `/orders/${order.statusToken}`)).body
    expect(status.checkoutUrl).toBe(checkoutUrl)

    expect((await submit(checkoutUrl)).body.status).toBe('SUCCESS')
    const paid = (await shopJson(null, 'GET', `/orders/${order.statusToken}`)).body
    expect(paid).toMatchObject({ fulfillment: 'PAID', balanceDueMinor: 0, payments: [] })
    expect(paid.paidAt).toBeTruthy()
    const tickets = (await kitchen()).body.tickets
    expect(tickets).toMatchObject([{ orderId: order.id, source: 'ONLINE', pickupAt: null }])
    const list = (await api.get(`/orders?fulfillment=PAID,READY&storeId=${store.id}`)).body.data
    expect(list.map((o: { id: string }) => o.id)).toEqual([order.id])

    expect((await api.post(`/orders/${order.id}/ready`, {})).body.fulfillment).toBe('READY')
    const done = (await api.post(`/orders/${order.id}/picked-up`, {})).body
    expect(done).toMatchObject({ status: 'COMPLETED', fulfillment: 'PICKED_UP' })
    expect(await events(order.id)).toEqual([
      'order.placed',
      'payment.succeeded',
      'order.paid',
      'order.ready',
      'order.completed',
    ])
  })

  it('take a pickup time from the menu, and refuse what is not offered', async () => {
    const { key, place, ids, api, store } = await setup()
    const menu = (await shopJson(key, 'GET', '/stores/main/menu')).body
    const later = menu.slots.at(-1)
    const ok = await place({ pickupAt: later })
    expect(ok.status).toBe(201)
    expect(ok.body.pickupAt).toBe(later)
    // Due 30 minutes before pickup, but never sooner than 15 minutes.
    const due = new Date(ok.body.paymentDueAt).getTime()
    expect(due).toBe(
      Math.max(
        new Date(later).getTime() - 30 * 60_000,
        new Date(ok.body.placedAt).getTime() + 15 * 60_000,
      ),
    )

    const odd = await place({
      pickupAt: new Date(new Date(later).getTime() + 60_000).toISOString(),
    })
    expect([odd.status, odd.body.error.message]).toEqual([
      422,
      'That pickup time is no longer available. Choose another one.',
    ])
    const latte = await place({
      lines: [{ variantId: ids.latte12, quantity: 1, modifierIds: [ids.single] }],
    })
    expect([latte.status, latte.body.error.code]).toEqual([422, 'item_unavailable'])
    const tooMany = await place({ lines: [{ variantId: ids.croissant, quantity: 9 }] })
    expect([tooMany.status, tooMany.body.error.code]).toEqual([409, 'insufficient_stock'])

    await api.patch(`/stores/${store.id}`, { onlineOrders: false })
    const paused = await place()
    expect([paused.status, paused.body.error.code]).toEqual([409, 'not_accepting'])
  })

  it('answer a retried request with the same order', async () => {
    const { place } = await setup()
    const id = uuidv7()
    const first = await place({ id })
    const again = await place({ id })
    expect([first.status, again.status]).toEqual([201, 200])
    expect(again.body.statusToken).toBe(first.body.statusToken)
    const other = await place({ id, contact: { email: 'eve@example.com' } })
    expect(other.status).toBe(409)
  })

  it('keep only the newest checkout open', async () => {
    const { place, pay, submit } = await setup()
    const order = (await place()).body
    const first = await pay(order.statusToken)
    const second = await pay(order.statusToken)
    expect(second.checkoutUrl).not.toBe(first.checkoutUrl)
    const stale = await submit(first.checkoutUrl)
    expect(stale.status).toBe(409)
    const rows = await db.client.payment.findMany({ where: { orderId: order.id } })
    expect(rows.map((p) => p.status).sort()).toEqual(['CANCELED', 'PENDING'])
  })

  it('are canceled when nobody pays in time, with the stock put back', async () => {
    const { place, pay, croissants, onHand, events } = await setup()
    const order = (await place()).body
    await pay(order.statusToken)
    expect(await onHand(croissants.id)).toBe(3)
    await db.client.order.update({
      where: { id: order.id },
      data: { paymentDueAt: new Date(Date.now() - 1000) },
    })
    expect(await sweepOnlineOrders(db, services)).toBeGreaterThanOrEqual(1)
    const view = (await shopJson(null, 'GET', `/orders/${order.statusToken}`)).body
    expect(view).toMatchObject({
      fulfillment: 'CANCELED',
      canceledReason: 'Not paid in time',
      payments: [],
      checkoutUrl: null,
    })
    expect(await onHand(croissants.id)).toBe(5)
    expect(await events(order.id)).toEqual([
      'order.placed',
      'payment.failed',
      'order.voided',
      'order.canceled',
    ])
    const late = await shopJson(null, 'POST', `/orders/${order.statusToken}/pay`, {
      provider: 'fake-wallet',
    })
    expect([late.status, late.body.error.message]).toEqual([
      409,
      'This order was canceled. Place a new one.',
    ])
  })

  it('are canceled on sight once past due', async () => {
    const { place } = await setup()
    const order = (await place()).body
    await db.client.order.update({
      where: { id: order.id },
      data: { paymentDueAt: new Date(Date.now() - 1000) },
    })
    const view = (await shopJson(null, 'GET', `/orders/${order.statusToken}`)).body
    expect(view.fulfillment).toBe('CANCELED')
  })

  it('count as paid however the payment came', async () => {
    const { place, api } = await setup()
    const order = (await place()).body
    const cash = await api.post(`/orders/${order.id}/payments`, {
      method: 'CASH',
      amountMinor: order.totalMinor,
    })
    expect(cash.body.fulfillment).toBe('PAID')
  })

  it('are refunded when staff cancel them', async () => {
    const { t, place, pay, submit, croissants, onHand, events } = await setup()
    const order = (await place()).body
    await submit((await pay(order.statusToken)).checkoutUrl)
    const staff = t.as((await t.member('STAFF')).caller)
    const canceled = await staff.post(`/orders/${order.id}/cancel-online`, {
      reason: 'We ran out of croissants.',
    })
    expect(canceled.status).toBe(200)
    expect(canceled.body).toMatchObject({
      status: 'VOIDED',
      fulfillment: 'CANCELED',
      paidMinor: 0,
      refundedMinor: 758,
    })
    expect(await onHand(croissants.id)).toBe(5)
    const event = await db.client.domainEvent.findFirst({
      where: { orderId: order.id, type: 'order.canceled' },
    })
    expect(event?.payload).toEqual({ reason: 'We ran out of croissants.', refunded: true })
    expect(await events(order.id)).toContain('refund.succeeded')
    const again = await staff.post(`/orders/${order.id}/cancel-online`, { reason: 'Again' })
    expect(again.status).toBe(200)
  })
})

describe('online order emails', () => {
  function message(eventId: string): QueueMessage {
    return { body: { eventId }, attempts: 1, ack() {}, retry() {} }
  }

  it('ask to pay, remind once after a failed payment, and confirm', async () => {
    const sent: EmailMessage[] = []
    const consumer = createTalaConsumer({
      db: testDb,
      orders: {
        mailer: {
          async send(m) {
            sent.push(m)
            return { id: String(sent.length) }
          },
        },
      },
    })
    const { place, pay, submit } = await setup()
    const order = (await place()).body
    const deliver = async () => {
      const rows = await db.client.domainEvent.findMany({
        where: { orderId: order.id, processedAt: null },
        orderBy: { id: 'asc' },
      })
      await consumer({ messages: rows.map((r) => message(r.id)) }, env)
    }
    await deliver()
    expect(sent.map((m) => m.subject)).toEqual([`Order ${order.number}: pay to confirm it`])
    expect(sent[0]).toMatchObject({
      to: 'ada@example.com',
      idempotencyKey: `tala-online/${order.id}/placed`,
    })
    expect(sent[0]?.text).toContain(order.statusUrl)

    // A checkout that ran out of time: one reminder, not two.
    const expire = async () => {
      await pay(order.statusToken)
      await db.client.payment.updateMany({
        where: { orderId: order.id, status: 'PENDING' },
        data: { expiresAt: new Date(Date.now() - 1000) },
      })
      await shopJson(null, 'GET', `/orders/${order.statusToken}`)
      await deliver()
    }
    await expire()
    await expire()
    expect(sent.map((m) => m.subject).slice(1)).toEqual([
      `Order ${order.number}: your payment didn't go through`,
    ])

    await submit((await pay(order.statusToken)).checkoutUrl)
    await deliver()
    expect(sent.at(-1)?.subject).toBe(`Order ${order.number}: we've got it`)
  })
})
