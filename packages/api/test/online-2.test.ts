import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import type { EmailMessage, PaymentAdapter } from '../src/index.js'
import { today } from '../src/lib/business-day.js'
import { cafe } from './fixtures.js'
import { call, createTestApp } from './helpers.js'

/** Online ordering, release 2 (docs/design/online-ordering-2.md). */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)))

const wallet: PaymentAdapter = {
  id: 'fake-wallet',
  label: 'Fake wallet',
  methods: ['CRYPTO'],
  async setup(settings) {
    return { config: { address: settings.address }, externalAccountId: String(settings.address) }
  },
  checkout: {
    async view(payment) {
      return { amount: payment.amountMinor + payment.tipMinor }
    },
    async submit(payment) {
      return { status: 'SUCCESS', externalId: `tx-${payment.id}`, payer: '0xpayer' }
    },
  },
  async refund(request) {
    return { status: 'SUCCESS', externalId: `refund-${request.refundId}` }
  },
}

const sent: EmailMessage[] = []
const mailer = {
  async send(message: EmailMessage) {
    sent.push(message)
    return { id: String(sent.length) }
  },
}
const app = createTestApp({
  payments: [wallet],
  encryptionKey: KEY,
  shopAccounts: { mailer },
})
const noAccounts = createTestApp({ payments: [wallet], encryptionKey: KEY })

function noonZone() {
  const offset = 12 - new Date().getUTCHours()
  if (offset === 0) return 'Etc/GMT'
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`
}
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: '06:00', until: '22:00' }))

let ip = '203.0.113.1'
const shopJson = async (
  key: string | null,
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
  target = app,
) => {
  const res = await target.request(
    `/v1/shop${path}`,
    {
      method,
      headers: {
        'cf-connecting-ip': ip,
        ...(key ? { 'x-tala-key': key } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
  const text = await res.text()
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any }
}

async function setup(store: Record<string, unknown> = {}) {
  ip = `198.51.100.${Math.floor(Math.random() * 250)}-${uuidv7()}`
  const ctx = await cafe({ target: app })
  const { api } = ctx
  const patched = await api.patch(`/stores/${ctx.store.id}`, {
    timezone: noonZone(),
    onlineOrders: true,
    onlineHours: EVERY_DAY,
    kitchenScreen: true,
    ...store,
  })
  expect(patched.status, JSON.stringify(patched.body)).toBe(200)
  const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
  expect((await api.put('/payment-modules/fake-wallet', { settings: { address } })).status).toBe(
    200,
  )
  const channel = (await api.post('/channels', { name: 'Website', allItems: true })).body
  const key: string = channel.publishableKey
  const place = async (body: Record<string, unknown> = {}) => {
    const r = await shopJson(key, 'POST', '/orders', {
      storeId: ctx.store.id,
      lines: [{ variantId: ctx.ids.croissant, quantity: 2 }],
      contact: { email: 'ada@example.com', name: 'Ada' },
      pickupAt: null,
      ...body,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    return r.body
  }
  const payNow = async (token: string, tipMinor = 0) => {
    const r = await shopJson(null, 'POST', `/orders/${token}/pay`, {
      provider: 'fake-wallet',
      tipMinor,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const done = await call(
      null,
      'POST',
      `/v1/checkout/${r.body.checkoutUrl.split('/').at(-1)}`,
      { data: {} },
      app,
    )
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    return (await shopJson(null, 'GET', `/orders/${token}`)).body
  }
  return { ...ctx, channel, key, place, payNow }
}

/** Sign in as `email` with the code from the last email. */
async function signIn(key: string, email: string) {
  sent.length = 0
  const asked = await shopJson(key, 'POST', '/sign-in', { email })
  expect(asked.status, JSON.stringify(asked.body)).toBe(202)
  const code = sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
  expect(code).toBeTruthy()
  const verified = await shopJson(key, 'POST', '/sign-in/verify', { email, code })
  expect(verified.status, JSON.stringify(verified.body)).toBe(200)
  return verified.body as { token: string; customer: any }
}

describe('partner channels', () => {
  it('carry their own branding to the menu', async () => {
    const { api, channel, key } = await setup()
    const bad = await api.patch(`/channels/${channel.id}`, { logoUrl: 'http://x.example/l.png' })
    expect(bad.status).toBe(400)
    const badColor = await api.patch(`/channels/${channel.id}`, { theme: { accent: 'red' } })
    expect(badColor.status).toBe(400)

    const updated = await api.patch(`/channels/${channel.id}`, {
      displayName: 'Hotel Sol café',
      theme: { accent: '#0a7d5a', radius: 4 },
      logoUrl: 'https://hotel.example/logo.png',
      siteUrl: 'https://hotel.example/cafe',
    })
    expect(updated.status, JSON.stringify(updated.body)).toBe(200)
    expect(updated.body).toMatchObject({ displayName: 'Hotel Sol café', theme: { radius: 4 } })

    const menu = (await shopJson(key, 'GET', '/stores/main/menu')).body
    expect(menu.channel).toEqual({
      name: 'Hotel Sol café',
      title: 'Hotel Sol café',
      theme: { accent: '#0a7d5a', radius: 4 },
      logoUrl: 'https://hotel.example/logo.png',
    })
    expect(menu.accounts).toBe(true)
  })

  it('are reported apart, and filter the orders list', async () => {
    const { api, store, place, payNow, ids } = await setup()
    const order = await place()
    await payNow(order.statusToken)
    expect((await api.post(`/orders/${order.id}/picked-up`, {})).status).toBe(200)

    // And a sale at the counter.
    const counter = (
      await api.post('/orders', {
        storeId: store.id,
        lines: [{ variantId: ids.croissant, quantity: 1 }],
      })
    ).body
    await api.post(`/orders/${counter.id}/payments`, {
      method: 'CASH',
      amountMinor: counter.balanceDueMinor,
    })
    expect((await api.post(`/orders/${counter.id}/complete`, {})).status).toBe(200)

    expect((await api.get('/orders?channelId=web')).status).toBe(400)
    const channelId = (await api.get(`/orders/${order.id}`)).body.channelId
    const list = (await api.get(`/orders?channelId=${channelId}`)).body.data
    expect(list.map((o: { id: string }) => o.id)).toEqual([order.id])
    expect(list[0].channelName).toBe('Website')
    const inStore = (await api.get('/orders?channelId=none')).body.data
    expect(inStore.map((o: { id: string }) => o.id)).toEqual([counter.id])

    const day = today(noonZone(), 0)
    const report = (
      await api.get(`/reports/sales?storeId=${store.id}&from=${day}&to=${day}&groupBy=channel`)
    ).body
    expect(report.rows).toEqual([
      expect.objectContaining({ key: `channel:${channelId}`, label: 'Website', orders: 1 }),
      expect.objectContaining({ key: 'store', label: 'In store', orders: 1 }),
    ])
  })

  it('have a shop-only OpenAPI document for partners', async () => {
    const res = await app.request('/v1/shop/openapi.json', {}, env)
    expect(res.status).toBe(200)
    const doc = (await res.json()) as any
    const paths = Object.keys(doc.paths)
    expect(paths.length).toBeGreaterThan(8)
    expect(paths.every((p) => p.startsWith('/v1/shop/'))).toBe(true)
    expect(doc.components.schemas.ShopMenu).toBeTruthy()
    expect(doc.components.schemas.Order).toBeUndefined()
    expect(Object.keys(doc.components.securitySchemes)).toEqual(['shopKey', 'shopCustomer'])
  })
})

describe('orders for another day', () => {
  it('are offered within the days ahead, and paid within a day', async () => {
    const { api, store, key, place, payNow } = await setup({ onlineDaysAhead: 3 })
    const menu = (await shopJson(key, 'GET', '/stores/main/menu')).body
    expect(menu.days).toHaveLength(4)
    expect(menu.days[0].slots).toEqual(menu.slots)
    const later = menu.days[3].slots[0]

    const order = await place({ pickupAt: later })
    expect(order.pickupAt).toBe(later)
    const window = new Date(order.paymentDueAt).getTime() - new Date(order.placedAt).getTime()
    expect(window).toBe(24 * 3_600_000)

    // Paid, but not on the kitchen screen until its day.
    const paid = await payNow(order.statusToken)
    expect(paid.fulfillment).toBe('PAID')
    expect((await api.get(`/kitchen?storeId=${store.id}`)).body.tickets).toEqual([])

    // An order for today still shows.
    const now = await place({ pickupAt: menu.days[0].slots[0] })
    await payNow(now.statusToken)
    const tickets = (await api.get(`/kitchen?storeId=${store.id}`)).body.tickets
    expect(tickets.map((t: { orderId: string }) => t.orderId)).toEqual([now.id])
  })

  it('are refused past the days ahead', async () => {
    const { key, store, ids } = await setup({ onlineDaysAhead: 1 })
    const far = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const r = await shopJson(key, 'POST', '/orders', {
      storeId: store.id,
      lines: [{ variantId: ids.croissant, quantity: 1 }],
      contact: { email: 'ada@example.com' },
      pickupAt: far,
    })
    expect(r.status).toBe(422)
  })
})

describe('codes, points and tips', () => {
  it('take a code before paying, and take it off again', async () => {
    const { api, place } = await setup()
    await api.post('/promotions', {
      name: 'Welcome',
      trigger: 'CODE',
      code: 'HELLO',
      reward: { kind: 'amount_off', minor: 100 },
    })
    const order = await place()
    const bad = await shopJson(null, 'POST', `/orders/${order.statusToken}/code`, { code: 'NOPE' })
    expect(bad.status).toBe(404)
    expect(bad.body.error.message).toMatch(/isn't a promo code/)

    const withCode = await shopJson(null, 'POST', `/orders/${order.statusToken}/code`, {
      code: 'hello',
    })
    expect(withCode.status, JSON.stringify(withCode.body)).toBe(200)
    expect(withCode.body.discounts).toMatchObject([{ kind: 'code', code: 'HELLO' }])
    expect(withCode.body.totalMinor).toBeLessThan(order.totalMinor)

    const discountId = withCode.body.discounts[0].id
    const removed = await shopJson(
      null,
      'DELETE',
      `/orders/${order.statusToken}/discounts/${discountId}`,
    )
    expect(removed.status).toBe(200)
    expect(removed.body.discounts).toEqual([])
    expect(removed.body.totalMinor).toBe(order.totalMinor)
  })

  it('take a tip with the payment, only when the store asks for one', async () => {
    const off = await setup()
    const o1 = await off.place()
    const refused = await shopJson(null, 'POST', `/orders/${o1.statusToken}/pay`, {
      provider: 'fake-wallet',
      tipMinor: 100,
    })
    expect(refused.status).toBe(422)

    const on = await setup({ onlineTipPercents: [10, 15, 20] })
    const menu = (await shopJson(on.key, 'GET', '/stores/main/menu')).body
    expect(menu.tipPercents).toEqual([10, 15, 20])
    const o2 = await on.place()
    expect(o2.tipPercents).toEqual([10, 15, 20])
    const paid = await on.payNow(o2.statusToken, 76)
    expect(paid).toMatchObject({ fulfillment: 'PAID', tipMinor: 76, tipPercents: [] })
    expect((await on.api.get(`/orders/${o2.id}`)).body.tipMinor).toBe(76)
  })

  it('spend points only for the signed-in customer', async () => {
    const { api, key, place } = await setup()
    await api.put('/loyalty', { active: true })
    const order = await place()
    const customerId = (await api.get(`/orders/${order.id}`)).body.customerId
    await api.post(`/customers/${customerId}/loyalty/adjustments`, { points: 400, note: 'Gift' })

    const anon = await shopJson(null, 'POST', `/orders/${order.statusToken}/points`, {
      amountMinor: 100,
    })
    expect(anon.status).toBe(401)
    const mallory = await signIn(key, 'mallory@example.com')
    const wrong = await shopJson(
      null,
      'POST',
      `/orders/${order.statusToken}/points`,
      { amountMinor: 100 },
      { 'x-tala-customer': mallory.token },
    )
    expect(wrong.status).toBe(403)

    const ada = await signIn(key, 'ada@example.com')
    expect(ada.customer).toMatchObject({ email: 'ada@example.com', name: 'Ada', points: 400 })
    const spent = await shopJson(
      null,
      'POST',
      `/orders/${order.statusToken}/points`,
      { amountMinor: 100 },
      { 'x-tala-customer': ada.token },
    )
    expect(spent.status, JSON.stringify(spent.body)).toBe(200)
    expect(spent.body.discounts).toMatchObject([{ kind: 'points', amountMinor: 100 }])
    const me = (await shopJson(key, 'GET', '/me', undefined, { 'x-tala-customer': ada.token })).body
    expect(me.points).toBe(200)
  })
})

describe('customer accounts', () => {
  it('sign in with an emailed code, keep details and list orders to order again', async () => {
    const { key, place, ids, channel, api } = await setup()
    await api.patch(`/channels/${channel.id}`, { siteUrl: 'https://cafe.example/order' })
    const order = await place({
      lines: [{ variantId: ids.croissant, quantity: 2, note: 'Warm' }],
    })

    sent.length = 0
    expect((await shopJson(key, 'POST', '/sign-in', { email: 'Ada@Example.com' })).status).toBe(202)
    const email = sent.at(-1)
    expect(email?.to).toBe('ada@example.com')
    const code = email?.text.match(/\b(\d{6})\b/)?.[1] ?? ''
    expect(email?.text).toContain(`https://cafe.example/order#tala-sign-in=${code}`)

    const wrongCode = code === '000000' ? '111111' : '000000'
    const wrong = await shopJson(key, 'POST', '/sign-in/verify', {
      email: 'ada@example.com',
      code: wrongCode,
    })
    expect(wrong.status).toBe(422)
    const ok = await shopJson(key, 'POST', '/sign-in/verify', { email: 'ada@example.com', code })
    expect(ok.status).toBe(200)
    // A code works once.
    const again = await shopJson(key, 'POST', '/sign-in/verify', { email: 'ada@example.com', code })
    expect(again.status).toBe(422)

    const auth = { 'x-tala-customer': ok.body.token }
    const updated = await shopJson(key, 'PATCH', '/me', { phone: '7000-0000' }, auth)
    expect(updated.body).toMatchObject({ name: 'Ada', phone: '7000-0000', points: null })

    const history = (await shopJson(key, 'GET', '/me/orders', undefined, auth)).body
    expect(history.orders).toHaveLength(1)
    expect(history.orders[0]).toMatchObject({
      number: order.number,
      statusToken: order.statusToken,
      lines: [{ variantId: ids.croissant, quantity: 2, modifierIds: [], note: 'Warm' }],
    })

    // Another business's key doesn't take this session.
    const other = await setup()
    const foreign = await shopJson(other.key, 'GET', '/me', undefined, auth)
    expect(foreign.status).toBe(401)

    expect((await shopJson(key, 'POST', '/me/sign-out', undefined, auth)).status).toBe(204)
    expect((await shopJson(key, 'GET', '/me', undefined, auth)).status).toBe(401)
  })

  it('end a code after 5 wrong tries, and limit how many codes are sent', async () => {
    const { key } = await setup()
    sent.length = 0
    await shopJson(key, 'POST', '/sign-in', { email: 'bo@example.com' })
    const code = sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? ''
    const wrongCode = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) {
      await shopJson(key, 'POST', '/sign-in/verify', { email: 'bo@example.com', code: wrongCode })
    }
    const late = await shopJson(key, 'POST', '/sign-in/verify', { email: 'bo@example.com', code })
    expect(late.status).toBe(422)
    expect(late.body.error.message).toMatch(/expired/)

    for (let i = 0; i < 4; i++) await shopJson(key, 'POST', '/sign-in', { email: 'bo@example.com' })
    const sixth = await shopJson(key, 'POST', '/sign-in', { email: 'bo@example.com' })
    expect(sixth.status).toBe(429)
  })

  it('are off without a mailer', async () => {
    const { key } = await setup()
    const menu = (await shopJson(key, 'GET', '/stores/main/menu', undefined, {}, noAccounts)).body
    expect(menu).toMatchObject({ accounts: false, loyalty: null })
    const r = await shopJson(key, 'POST', '/sign-in', { email: 'a@example.com' }, {}, noAccounts)
    expect(r.status).toBe(501)
  })
})
