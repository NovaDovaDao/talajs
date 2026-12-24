import { env } from 'cloudflare:workers'
import type { TalaDb } from '@talajs/db'
import { describe, expect, it } from 'vitest'
import { cloudflareAccess } from '../src/auth/cloudflare-access.js'
import { oidc } from '../src/auth/oidc.js'
import { serviceToken } from '../src/auth/service-token.js'
import { createTalaApp, type PaymentAdapter } from '../src/index.js'
import { menuChanged } from '../src/lib/menu-cache.js'
import { cafe } from './fixtures.js'
import {
  ACCESS_AUD,
  ACCESS_TEAM,
  AUDIENCE,
  ISSUER,
  jwks,
  SERVICE_TOKEN,
  testDb,
} from './helpers.js'

/** Counts every use of the database, so a test can tell a request did no database work. */
let uses = 0
const counted = (e: Cloudflare.Env): TalaDb => {
  const db = testDb(e)
  return {
    get client() {
      uses++
      return db.client
    },
    forTenant: (tenantId) => {
      uses++
      return db.forTenant(tenantId)
    },
    run: (fn) => db.run(fn),
    dispose: () => db.dispose(),
  }
}

/** A way to pay online, so the shop takes orders (only then is its menu cached). */
const wallet: PaymentAdapter = {
  id: 'fake-wallet',
  methods: ['CRYPTO'],
  async setup(settings) {
    return { config: { address: settings.address }, externalAccountId: String(settings.address) }
  },
  checkout: {
    async view(payment) {
      return { amount: payment.amountMinor }
    },
    async submit() {
      return { status: 'FAILED', failureReason: 'Declined' }
    },
  },
}

const app = createTalaApp<Cloudflare.Env>({
  db: counted,
  payments: [wallet],
  encryptionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  auth: [
    serviceToken({ token: SERVICE_TOKEN }),
    oidc({ issuer: ISSUER, audience: AUDIENCE, jwks }),
    cloudflareAccess({ teamDomain: ACCESS_TEAM, audience: ACCESS_AUD, jwks }),
  ],
})

async function usesDuring(fn: () => Promise<unknown>) {
  const before = uses
  await fn()
  return uses - before
}

const menu = (key: string, headers: Record<string, string> = {}) =>
  app.request(
    '/v1/shop/stores/main/menu',
    { headers: { 'x-tala-key': key, 'cf-connecting-ip': crypto.randomUUID(), ...headers } },
    env,
  )

describe('requests that need no database do no database work', () => {
  it('turns away a missing token, a bad shop key, an unknown route and a preflight', async () => {
    const statuses: number[] = []
    const n = await usesDuring(async () => {
      statuses.push((await app.request('/v1/me', {}, env)).status)
      statuses.push((await menu('pk_nope')).status)
      statuses.push((await menu(`pk_${'x'.repeat(31)}!`)).status)
      statuses.push((await app.request('/v1/nothing-here', {}, env)).status)
      statuses.push(
        (
          await app.request(
            '/v1/shop/stores/main/menu',
            {
              method: 'OPTIONS',
              headers: { origin: 'https://cafe.example', 'access-control-request-method': 'GET' },
            },
            env,
          )
        ).status,
      )
    })
    expect(statuses).toEqual([401, 401, 401, 401, 204])
    expect(n).toBe(0)
  })
})

describe('the shop menu cache', () => {
  async function shop() {
    const ctx = await cafe({ target: app as never })
    // Open all day in a zone where it's around noon now.
    const offset = 12 - new Date().getUTCHours()
    const timezone =
      offset === 0 ? 'Etc/GMT' : offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`
    await ctx.api.patch(`/stores/${ctx.store.id}`, {
      timezone,
      onlineOrders: true,
      onlineHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: '00:00', until: '23:59' })),
    })
    await ctx.api.put('/payment-modules/fake-wallet', {
      settings: { address: `0x${crypto.randomUUID().replace(/-/g, '')}` },
    })
    const channel = (await ctx.api.post('/channels', { name: 'Website', allItems: true })).body
    return { ...ctx, key: channel.publishableKey as string }
  }

  it('serves the same menu again from memory, with an ETag the browser can send back', async () => {
    const { key } = await shop()
    const first = await menu(key)
    expect(first.status).toBe(200)
    expect(((await first.clone().json()) as { accepting: boolean }).accepting).toBe(true)
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^"[0-9a-f]{24}"$/)
    const body = await first.text()

    let again: Response | undefined
    expect(
      await usesDuring(async () => {
        again = await menu(key)
      }),
    ).toBe(0)
    expect(again?.headers.get('etag')).toBe(etag)
    expect(await again?.text()).toBe(body)
    expect(again?.headers.get('content-type')).toContain('application/json')

    const unchanged = await menu(key, { 'if-none-match': etag ?? '' })
    expect(unchanged.status).toBe(304)
    expect(await unchanged.text()).toBe('')
  })

  it('does not keep a menu that takes no orders, so a fixed shop opens at once', async () => {
    const { key, api, store } = await shop()
    await api.patch(`/stores/${store.id}`, { onlineOrders: false })
    expect(((await (await menu(key)).json()) as { accepting: boolean }).accepting).toBe(false)
    expect(await usesDuring(async () => menu(key))).toBeGreaterThan(0)
  })

  it('builds the menu again as soon as the business changes something', async () => {
    const { key, api, croissant } = await shop()
    const before = (await (await menu(key)).json()) as { items: { id: string; name: string }[] }
    expect(before.items.find((i) => i.id === croissant.id)?.name).toBe(croissant.name)

    expect((await api.patch(`/items/${croissant.id}`, { name: 'Butter croissant' })).status).toBe(
      200,
    )
    const after = (await (await menu(key)).json()) as { items: { id: string; name: string }[] }
    expect(after.items.find((i) => i.id === croissant.id)?.name).toBe('Butter croissant')
  })

  it('keeps menus of different businesses apart', async () => {
    const [a, b] = await Promise.all([shop(), shop()])
    const [ma, mb] = await Promise.all([menu(a.key), menu(b.key)])
    const ids = async (r: Response) =>
      ((await r.json()) as { items: { id: string }[] }).items.map((i) => i.id)
    const [ia, ib] = [await ids(ma), await ids(mb)]
    expect(ia).toContain(a.croissant.id)
    expect(ib).toContain(b.croissant.id)
    expect(ib).not.toContain(a.croissant.id)
    // A change for one business leaves the other's cached menu alone.
    menuChanged(a.t.tenantId)
    expect(await usesDuring(async () => menu(b.key))).toBe(0)
    expect(await usesDuring(async () => menu(a.key))).toBeGreaterThan(0)
  })
})
