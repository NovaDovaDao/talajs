import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModuleState, PaymentAdapter } from '../src/index.js'
import { cafe } from './fixtures.js'
import { createTestApp } from './helpers.js'

/** The shop's title, and payment checks that don't close the shop over one failure. */

/** What the fake module's status check does next. */
let next: 'ready' | 'throw' | 'not-set-up' | 'slow' = 'ready'
let checks = 0
const flaky: PaymentAdapter = {
  id: 'flaky-wallet',
  label: 'Flaky wallet',
  methods: ['CRYPTO'],
  async status(): Promise<ModuleState> {
    checks++
    if (next === 'throw') throw new Error('rpc timeout')
    if (next === 'slow') return new Promise(() => {})
    if (next === 'not-set-up') return { status: 'NOT_SET_UP', message: 'Enter a wallet.' }
    return { status: 'READY' }
  },
  checkout: {
    async view(payment) {
      return { amount: payment.amountMinor }
    },
    async submit(payment) {
      return { status: 'SUCCESS', externalId: `tx-${payment.id}` }
    },
  },
}
const app = createTestApp({ payments: [flaky] })

function noonZone() {
  const offset = 12 - new Date().getUTCHours()
  if (offset === 0) return 'Etc/GMT'
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`
}
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: '06:00', until: '22:00' }))

let ip = '203.0.113.1'
const shopJson = async (key: string, method: string, path: string, body?: unknown) => {
  const res = await app.request(
    `/v1/shop${path}`,
    {
      method,
      headers: {
        'cf-connecting-ip': ip,
        'x-tala-key': key,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
  return { status: res.status, body: (await res.json()) as any }
}

async function setup(channel: Record<string, unknown> = {}) {
  next = 'ready'
  ip = `198.51.100.${Math.floor(Math.random() * 250)}-${uuidv7()}`
  const ctx = await cafe({ target: app })
  await ctx.api.patch(`/stores/${ctx.store.id}`, {
    timezone: noonZone(),
    onlineOrders: true,
    onlineHours: EVERY_DAY,
  })
  const created = (await ctx.api.post('/channels', { name: 'Website', allItems: true, ...channel }))
    .body
  const key: string = created.publishableKey
  const menu = () => shopJson(key, 'GET', '/stores/main/menu')
  const place = () =>
    shopJson(key, 'POST', '/orders', {
      storeId: ctx.store.id,
      lines: [{ variantId: ctx.ids.croissant, quantity: 1 }],
      contact: { email: 'ada@example.com', name: 'Ada' },
      pickupAt: null,
    })
  return { ...ctx, channel: created, key, menu, place }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a payment module's status check", () => {
  it('keeps the shop open when it fails after succeeding', async () => {
    const { menu } = await setup()
    expect((await menu()).body).toMatchObject({
      accepting: true,
      payments: [{ provider: 'flaky-wallet' }],
    })

    // Past the cache, the next check throws: the last known state stands, and it's logged.
    const later = Date.now() + 61_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    next = 'throw'
    const after = await menu()
    expect(after.body).toMatchObject({ accepting: true, messageCode: null })
    expect(after.body.payments).toHaveLength(1)
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/"flaky-wallet".*last known.*rpc timeout/),
    )
  })

  it('keeps the shop open when it times out', async () => {
    const { menu } = await setup()
    expect((await menu()).body.accepting).toBe(true)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    next = 'slow'
    expect((await menu()).body.accepting).toBe(true)
  }, 10_000)

  it('closes online orders when the module says it is not set up', async () => {
    const { menu, place } = await setup()
    next = 'not-set-up'
    const closed = await menu()
    expect(closed.body).toMatchObject({ accepting: false, messageCode: 'closed.noPayments' })
    expect(closed.body.payments).toEqual([])
    expect((await place()).body.error.messageCode).toBe('closed.noPayments')
  })

  it('is trusted for a minute, then asked again', async () => {
    const { menu } = await setup()
    await menu()
    const before = checks
    next = 'not-set-up'
    expect((await menu()).body.accepting).toBe(true)
    expect(checks).toBe(before)

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    expect((await menu()).body.accepting).toBe(false)
    expect(checks).toBe(before + 1)
  })

  it('is asked again at once after a "not set up", so the shop reopens when it is fixed', async () => {
    const { menu } = await setup()
    next = 'not-set-up'
    expect((await menu()).body.accepting).toBe(false)
    next = 'ready'
    expect((await menu()).body.accepting).toBe(true)
  })

  it('is asked again at pay time, so a module that went down fails clearly', async () => {
    const { menu, place } = await setup()
    await menu()
    const placed = await place()
    expect(placed.status).toBe(201)
    next = 'not-set-up'
    const paid = await shopJson('', 'POST', `/orders/${placed.body.statusToken}/pay`, {
      provider: 'flaky-wallet',
    })
    expect(paid.status).toBe(422)
    expect(paid.body.error.messageCode).toBe('error.payOptionGone')
  })
})

describe("the shop's title", () => {
  it('is the display name alone when set', async () => {
    const { menu } = await setup({ displayName: 'ceui.cafe' })
    expect((await menu()).body.channel.title).toBe('ceui.cafe')
  })

  it("is the business's name, with the store's only when there are several", async () => {
    const { api, menu } = await setup()
    const one = (await menu()).body
    expect(one.channel.title).toBe(one.business.name)

    await api.post('/stores', { name: 'Plaza', slug: 'plaza', currency: 'USD' })
    expect((await menu()).body.channel.title).toBe(`${one.business.name} · Main`)
  })
})

describe("the channel's logo shape", () => {
  it('is part of the theme', async () => {
    const { api, channel, menu } = await setup({ theme: { logoShape: 'circle' } })
    expect((await menu()).body.channel.theme).toEqual({ logoShape: 'circle' })
    const bad = await api.patch(`/channels/${channel.id}`, { theme: { logoShape: 'star' } })
    expect(bad.status).toBe(400)
  })
})
