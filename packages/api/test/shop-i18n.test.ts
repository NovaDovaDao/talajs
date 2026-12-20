import { env } from 'cloudflare:workers'
import { type ShopLocalePack, uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import {
  createTalaConsumer,
  type EmailMessage,
  type OnlineEmailData,
  type PaymentAdapter,
  type QueueMessage,
  renderOnlineEmail,
  renderSignInEmail,
} from '../src/index.js'
import { cafe } from './fixtures.js'
import { call, createTestApp, testDb } from './helpers.js'

/** Languages for online ordering (docs/design/shop-i18n.md). */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)))
const db = testDb(env)

/** A partial pack: what it leaves out falls back to English, key by key. */
const es: ShopLocalePack = {
  locale: 'es',
  messages: {
    'email.hiName': ({ name }) => `Hola ${name}:`,
    'email.placed.subject': ({ number }) => `Pedido ${number}: paga para confirmarlo`,
    'email.paid.subject': ({ number }) => `Pedido ${number}: lo tenemos`,
    'email.ready.subject': ({ number }) => `El pedido ${number} está listo`,
    'email.canceled.subject': ({ number }) => `El pedido ${number} se canceló`,
    'email.reminder.subject': ({ number }) => `Pedido ${number}: tu pago no se completó`,
    'email.total': ({ total }) => `Total: ${total}`,
    'email.signIn.subject': ({ code, shop }) => `${code} es tu código para ${shop}`,
  },
}
const esSV: ShopLocalePack = {
  locale: 'es-SV',
  messages: { 'email.ready.subject': ({ number }) => `¡Su pedido ${number} ya está listo!` },
}

const wallet: PaymentAdapter = {
  id: 'fake-wallet',
  label: 'Fake wallet',
  methods: ['CRYPTO'],
  async setup(settings) {
    return { config: { address: settings.address }, externalAccountId: String(settings.address) }
  },
  checkout: {
    async view(payment) {
      return { amount: payment.amountMinor }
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
  shopAccounts: { mailer, locales: [es, esSV] },
})

function noonZone() {
  const offset = 12 - new Date().getUTCHours()
  if (offset === 0) return 'Etc/GMT'
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`
}
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: '06:00', until: '22:00' }))

let ip = '203.0.113.1'
const shopJson = async (key: string | null, method: string, path: string, body?: unknown) => {
  const res = await app.request(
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
  const text = await res.text()
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any }
}

async function setup({ open = true } = {}) {
  ip = `198.51.100.${Math.floor(Math.random() * 250)}-${uuidv7()}`
  const ctx = await cafe({ target: app })
  const { api } = ctx
  await api.patch(`/stores/${ctx.store.id}`, {
    timezone: noonZone(),
    onlineOrders: open,
    onlineHours: EVERY_DAY,
    kitchenScreen: true,
  })
  const address = `0x${crypto.randomUUID().replace(/-/g, '')}`
  expect((await api.put('/payment-modules/fake-wallet', { settings: { address } })).status).toBe(
    200,
  )
  const channel = (await api.post('/channels', { name: 'Website', allItems: true })).body
  const key: string = channel.publishableKey
  const place = (body: Record<string, unknown> = {}) =>
    shopJson(key, 'POST', '/orders', {
      storeId: ctx.store.id,
      lines: [{ variantId: ctx.ids.croissant, quantity: 2 }],
      contact: { email: 'ada@example.com', name: 'Ada' },
      pickupAt: null,
      ...body,
    })
  return { ...ctx, key, place }
}

describe('the locale of an online order', () => {
  it('is stored in canonical form and shown to the shop, staff and checkout', async () => {
    const { api, key, place } = await setup()
    const placed = await place({ locale: 'ES-sv' })
    expect(placed.status, JSON.stringify(placed.body)).toBe(201)
    expect(placed.body.locale).toBe('es-SV')

    const status = await shopJson(null, 'GET', `/orders/${placed.body.statusToken}`)
    expect(status.body.locale).toBe('es-SV')
    expect((await api.get(`/orders/${placed.body.id}`)).body.locale).toBe('es-SV')

    const pay = await shopJson(null, 'POST', `/orders/${placed.body.statusToken}/pay`, {
      provider: 'fake-wallet',
    })
    expect(pay.status, JSON.stringify(pay.body)).toBe(200)
    const token = pay.body.checkoutUrl.split('/').at(-1)
    const view = await call(null, 'GET', `/v1/checkout/${token}`, undefined, app)
    expect(view.body.locale).toBe('es-SV')

    // Without one, the order has none: English.
    const plain = await place({ clientId: uuidv7() })
    expect(plain.body.locale).toBeNull()
    expect(key).toBeTruthy()
  })

  it('must be a language tag', async () => {
    const { place } = await setup()
    for (const locale of ['', 'x', 'not a tag', 'e'.repeat(40)]) {
      const r = await place({ locale })
      expect(r.status, locale).toBe(400)
    }
  })
})

describe('shop errors', () => {
  it('carry a message code and values the widget can translate', async () => {
    const paused = await setup({ open: false })
    const menu = (await shopJson(paused.key, 'GET', '/stores/main/menu')).body
    expect(menu).toMatchObject({ messageCode: 'closed.paused' })
    expect(menu.message).toMatch(/not taking online orders/)
    const refused = await paused.place()
    expect(refused.body.error).toMatchObject({
      code: 'not_accepting',
      messageCode: 'closed.paused',
    })

    const open = await setup()
    expect((await shopJson(open.key, 'GET', '/stores/main/menu')).body.messageCode).toBeNull()
    const gone = await open.place({ pickupAt: '2001-01-01T10:00:00.000Z' })
    expect(gone.status).toBe(422)
    expect(gone.body.error).toMatchObject({ messageCode: 'error.slotGone' })
    // The English message stays, for callers that don't translate.
    expect(gone.body.error.message).toMatch(/pickup time/)

    const order = (await open.place()).body
    const bad = await shopJson(null, 'POST', `/orders/${order.statusToken}/code`, { code: 'NOPE' })
    expect(bad.status).toBe(404)
    expect(bad.body.error).toMatchObject({
      code: 'not_found',
      messageCode: 'error.code.unknown',
      messageValues: { code: 'NOPE' },
    })
  })
})

describe('emails in the order language', () => {
  function message(eventId: string): QueueMessage {
    return { body: { eventId }, attempts: 1, ack() {}, retry() {} }
  }
  const mails: EmailMessage[] = []
  const consumer = createTalaConsumer({
    db: testDb,
    orders: {
      mailer: {
        async send(m) {
          mails.push(m)
          return { id: String(mails.length) }
        },
      },
      locales: [es, esSV],
    },
  })
  const deliver = async (orderId: string) => {
    const rows = await db.client.domainEvent.findMany({
      where: { orderId, processedAt: null },
      orderBy: { id: 'asc' },
    })
    await consumer({ messages: rows.map((r) => message(r.id)) }, env)
  }

  it('follow the locale stored on the order, with English for the rest', async () => {
    const { place } = await setup()
    mails.length = 0
    const order = (await place({ locale: 'es-SV' })).body
    await deliver(order.id)
    expect(mails).toHaveLength(1)
    const placed = mails[0]
    expect(placed?.subject).toBe(`Pedido ${order.number}: paga para confirmarlo`)
    expect(placed?.text).toContain('Hola Ada:')
    // Not in the pack: English.
    expect(placed?.text).toContain('Pay now')
    expect(placed?.html).toContain('<html lang="es-SV">')

    const english = (await place({ clientId: uuidv7() })).body
    await deliver(english.id)
    expect(mails.at(-1)?.subject).toBe(`Order ${english.number}: pay to confirm it`)
  })

  it('pass the locale to a custom render', async () => {
    const seen: (string | null | undefined)[] = []
    const custom = createTalaConsumer({
      db: testDb,
      orders: {
        mailer,
        render(data) {
          seen.push(data.locale)
          return { subject: 's', html: 'h', text: 't' }
        },
      },
    })
    const { place } = await setup()
    const order = (await place({ locale: 'fr' })).body
    const rows = await db.client.domainEvent.findMany({ where: { orderId: order.id } })
    await custom({ messages: rows.map((r) => message(r.id)) }, env)
    expect(seen).toEqual(['fr'])
  })

  it('are written for every kind, falling back from es-SV to es to English', () => {
    const data = (kind: OnlineEmailData['kind'], locale: string | null): OnlineEmailData => ({
      kind,
      locale,
      tenantName: 'Café',
      storeName: 'Centro',
      timezone: 'UTC',
      now: new Date('2026-12-18T09:00:00Z'),
      reason: null,
      refunded: true,
      order: {
        number: '42',
        currency: 'USD',
        totalMinor: 450,
        contactName: 'Ada',
        pickupAt: null,
        paymentDueAt: new Date('2026-12-18T09:15:00Z'),
        statusUrl: 'https://shop.example/pay/order/t',
        lines: [{ name: 'Croissant', quantity: 2 }],
      },
    })
    const locales = [es, esSV]
    const subject = (kind: OnlineEmailData['kind'], locale: string | null) =>
      renderOnlineEmail(data(kind, locale), { locales }).subject

    expect(subject('placed', 'es-SV')).toBe('Pedido 42: paga para confirmarlo')
    expect(subject('reminder', 'es-SV')).toBe('Pedido 42: tu pago no se completó')
    expect(subject('paid', 'es-SV')).toBe('Pedido 42: lo tenemos')
    expect(subject('ready', 'es-SV')).toBe('¡Su pedido 42 ya está listo!')
    expect(subject('ready', 'es-MX')).toBe('El pedido 42 está listo')
    expect(subject('canceled', 'es')).toBe('El pedido 42 se canceló')
    // An unknown language, or no language: English.
    expect(subject('ready', 'ko')).toBe('Order 42 is ready')
    expect(subject('canceled', null)).toBe('Order 42 was canceled')

    // Money follows the language.
    const text = renderOnlineEmail(data('paid', 'es'), { locales }).text
    expect(text.replace(/\s/g, ' ')).toContain('Total: 4,50 US$')
    // No packs at all: English.
    expect(renderOnlineEmail(data('paid', 'es')).subject).toBe("Order 42: we've got it")
  })
})

describe('the sign-in email', () => {
  it('is written in the language the customer asked in', async () => {
    const { key } = await setup()
    sent.length = 0
    const asked = await shopJson(key, 'POST', '/sign-in', {
      email: 'ada@example.com',
      locale: 'es-SV',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(202)
    const code = sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(sent.at(-1)?.subject).toBe(`${code} es tu código para Test Café`)
    const row = await db.client.customerSignIn.findFirst({
      where: { email: 'ada@example.com' },
      orderBy: { createdAt: 'desc' },
    })
    expect(row?.locale).toBe('es-SV')

    const bad = await shopJson(key, 'POST', '/sign-in', { email: 'a@example.com', locale: '!' })
    expect(bad.status).toBe(400)

    const english = renderSignInEmail({
      shopName: 'Café',
      code: '123456',
      link: null,
      locale: 'ko',
    })
    expect(english.subject).toMatch(/123456/)
    expect(english.html).toContain('<html lang="en">')
  })
})
