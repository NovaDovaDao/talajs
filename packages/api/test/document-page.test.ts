import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutContext } from '../src/domain/checkout.js'
import { getOrder } from '../src/domain/orders.js'
import type { FiscalAccountContext, FiscalAdapter, StoredDocument } from '../src/index.js'
import { clientIp } from '../src/lib/rate-limit.js'
import { cafe } from './fixtures.js'
import { call, createTestApp, type TestApp, testDb } from './helpers.js'

/**
 * The page where a customer downloads the tax document of a sale (openspec: customer-document-page).
 * Titles start with the scenario's identifier. The authority is in memory and every person is made
 * up: nothing leaves the test.
 */

const KEY = btoa('k'.repeat(32))
const db = testDb(env)
const PAGE = '/v1/public/documents'
const LOOKUP = 'https://authority.example.test/lookup?code='
const REASON = 'Buyer 0614-PRIVATE is unknown'
const STAMP = 'SELLO-2027-ABCDEF'

// ── a tax authority in memory ───────────────────────────────────────────────

const authority = {
  answer: 'accept' as 'accept' | 'reject' | 'silent' | 'throw',
  refuseSale: false,
  noFiles: false,
  /** The accounts that `attachments` got, and what it could read from them. */
  copies: [] as { production: boolean; secrets: string; session: unknown }[],
}

const adapter: FiscalAdapter = {
  id: 'page-tax',
  label: 'Test tax authority',
  language: 'es',
  kinds: { 'page:invoice': 'Comprobante de prueba' },
  adjustmentKinds: { 'page:credit': 'Nota de crédito' },
  forms: { account: [] },
  async setup(settings) {
    return {
      config: {},
      secrets: { password: 'account-secret' },
      production: settings.production === true,
    }
  },
  async issue(sale, account, ctx) {
    if (authority.refuseSale) throw new Error('The store has no establishment code')
    const externalId = ctx.identity?.externalId ?? crypto.randomUUID().toUpperCase()
    return {
      kind: 'page:invoice',
      number: ctx.identity?.number ?? `INV-${await ctx.sequence('invoice')}`,
      externalId,
      document: {
        production: account.production,
        code: externalId,
        buyer: sale.customer,
        items: sale.lines.map((l) => l.description),
        total: sale.totalMinor,
      },
      qrUrl: `${LOOKUP}${externalId}&env=${account.production ? '01' : '00'}`,
    }
  },
  async transmit() {
    switch (authority.answer) {
      case 'accept':
        return { status: 'ACCEPTED', stamp: STAMP, signed: 'header.body.signature', response: {} }
      case 'reject':
        return { status: 'REJECTED', message: REASON, signed: 'x', response: { why: REASON } }
      case 'silent':
        return { status: 'UNREACHABLE', message: 'timeout', signed: null }
      default:
        throw new Error('Wrong password')
    }
  },
  async sign() {
    return 'header.body.signature'
  },
  async attachments(doc, account) {
    authority.copies.push({
      production: account.production,
      secrets: await account.secrets().then(
        (s) => JSON.stringify(s),
        () => 'refused',
      ),
      session: await account.session.get(),
    })
    if (authority.noFiles) return []
    return [
      {
        filename: `${doc.externalId}.pdf`,
        contentType: 'application/pdf',
        content: new TextEncoder().encode(`%PDF-1.7 ${doc.externalId}`),
      },
      {
        filename: `${doc.externalId}.json`,
        contentType: 'application/json',
        content: JSON.stringify({
          ...(doc.document as object),
          signature: doc.signed,
          stamp: doc.stamp,
        }),
      },
    ]
  },
  async invalidate(_doc, _request, account: FiscalAccountContext) {
    return {
      event: {
        kind: 'page:invalidation',
        number: null,
        externalId: crypto.randomUUID(),
        document: { production: account.production },
        qrUrl: null,
      },
      transmission: { status: 'ACCEPTED', stamp: 'VOID-STAMP', signed: 'x', response: {} },
    }
  },
  contingency: {
    async defer(doc: StoredDocument) {
      return { document: doc.document }
    },
    async report() {
      throw new Error('not used')
    },
    async send() {
      throw new Error('not used')
    },
    async results() {
      return null
    },
  },
  receipt: (doc) => ({
    lines: [
      { label: 'Código de generación', value: doc.externalId },
      { label: 'Sello de recepción', value: doc.stamp ?? 'Pendiente' },
    ],
    qrUrl: `${LOOKUP}${doc.externalId}`,
  }),
}

const target = createTestApp({ fiscal: adapter, encryptionKey: KEY })

beforeEach(() => {
  authority.answer = 'accept'
  authority.refuseSale = false
  authority.noFiles = false
  authority.copies = []
})
afterEach(() => {
  vi.restoreAllMocks()
})

// ── a customer's phone ──────────────────────────────────────────────────────

const ip = () => `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`

/** No credentials, and its own address, so the limits of one test don't touch another. */
async function visit(
  url: string,
  {
    headers = {},
    from = ip(),
    app = target,
    method = 'GET',
  }: {
    headers?: Record<string, string>
    from?: string
    app?: Pick<TestApp, 'request'>
    method?: string
  } = {},
) {
  const res = await app.request(
    url,
    { method, headers: { 'cf-connecting-ip': from, ...headers } },
    env,
  )
  // Bytes first: the PDF isn't text for the runtime.
  const text = new TextDecoder().decode(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, text }
}

const PROTECTED = {
  'cache-control': 'no-store, no-transform',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
}
const expectProtected = (answer: { headers: Headers }) =>
  expect(Object.fromEntries(answer.headers)).toMatchObject(PROTECTED)

// ── a business ──────────────────────────────────────────────────────────────

const BUYER = { name: 'Persona Inventada', email: 'persona@example.test', phone: '+503 7000 0001' }
const ITEM = 'Regalo sorpresa'
const PRICE = 54321

type Cafe = Awaited<ReturnType<typeof cafe>>

async function connected(settings: Record<string, unknown> = {}, app: TestApp = target) {
  const ctx = await cafe({ target: app, pricesIncludeTax: true })
  expect((await ctx.api.put('/fiscal', settings)).status).toBe(200)
  return ctx
}

async function openSale(ctx: Cafe, customerId?: string) {
  const order = (
    await ctx.api.post('/orders', {
      storeId: ctx.store.id,
      lines: [{ name: ITEM, unitPriceMinor: PRICE }],
      ...(customerId ? { customerId } : {}),
    })
  ).body
  await ctx.api.post(`/orders/${order.id}/payments`, { method: 'CASH', amountMinor: PRICE })
  return order.id as string
}

async function sell(ctx: Cafe, customerId?: string) {
  const done = await ctx.api.post(`/orders/${await openSale(ctx, customerId)}/complete`, {})
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  return done.body
}

/** What the queue does after a sale. */
const send = (ctx: Cafe) => ctx.api.post('/fiscal/sweep', {})

async function accepted(ctx: Cafe, customerId?: string) {
  const order = await sell(ctx, customerId)
  await send(ctx)
  const now = await get(ctx, order.id)
  expect(now.fiscal.status).toBe('ACCEPTED')
  return now
}

const get = async (ctx: Cafe, id: string) => (await ctx.api.get(`/orders/${id}`)).body
const tokenOf = (order: { documentPage: { url: string } }) =>
  order.documentPage.url.split('/').pop() as string
const newLink = (ctx: Cafe, id: string) => ctx.api.post(`/orders/${id}/document-link`)
const storedToken = async (id: string) =>
  (await db.client.order.findUniqueOrThrow({ where: { id }, select: { documentToken: true } }))
    .documentToken

/** Put the sale's documents in a state that takes days to reach. */
const setDocument = (
  orderId: string,
  data: Parameters<typeof db.client.fiscalDocument.updateMany>[0]['data'],
) => db.client.fiscalDocument.updateMany({ where: { orderId }, data })

const files = (html: string) =>
  [...html.matchAll(/href="([^"]*\/(?:pdf|json)[^"]*)"/g)].map((m) => m[1])
/** The page's links to files, followed as a browser does. */
const fileUrls = (pageUrl: string, html: string) =>
  files(html).map((href) => new URL(href ?? '', new URL(pageUrl, 'http://localhost')).href)

// ── the link ────────────────────────────────────────────────────────────────

describe('each sale with an invoice has a private link', () => {
  it('L1 gives each sale its own random link, which works without signing in', async () => {
    const ctx = await connected()
    const sales = [await sell(ctx), await sell(ctx)]
    for (const order of sales) {
      expect(order.documentPage).toEqual({
        url: expect.stringMatching(/^http:\/\/localhost\/v1\/public\/documents\/[0-9a-f]{32}$/),
        language: 'es',
      })
      const token = tokenOf(order)
      const digits = (id: string) => id.replaceAll('-', '').toLowerCase()
      expect(token).not.toBe(digits(order.id))
      expect(token).not.toBe(digits(order.fiscal.externalId))
      expect((await visit(order.documentPage.url)).status).toBe(200)
      // The same link each time the order is read.
      expect((await get(ctx, order.id)).documentPage).toEqual(order.documentPage)
    }
    expect(new Set(sales.map(tokenOf)).size).toBe(2)
  })

  it('L1 makes each link from 16 bytes of the secure random source', async () => {
    const ctx = await connected()
    const made: string[] = []
    const real = crypto.getRandomValues.bind(crypto)
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      const filled = real(array)
      if (filled instanceof Uint8Array && filled.length === 16) {
        made.push(Array.from(filled, (b) => b.toString(16).padStart(2, '0')).join(''))
      }
      return filled
    })
    const order = await sell(ctx)
    expect(made).toContain(tokenOf(order))
    const replaced = await newLink(ctx, order.id)
    expect(replaced.status).toBe(200)
    expect(tokenOf(replaced.body)).not.toBe(tokenOf(order))
    expect(made).toContain(tokenOf(replaced.body))
  })

  it('L1 works under any mount path', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const worker = new Hono().route('/tala', target)
    const { base, owner } = ctx.t
    const read = await call(
      owner.caller,
      'GET',
      `https://pos.example.test/tala${base}/orders/${order.id}`,
      undefined,
      worker as unknown as TestApp,
    )
    const url: string = read.body.documentPage.url
    expect(url).toBe(`https://pos.example.test/tala${PAGE}/${tokenOf(order)}`)
    const page = await visit(url, { app: worker })
    expect(page.status).toBe(200)
    for (const file of fileUrls(url, page.text)) {
      expect((await visit(file, { app: worker })).status).toBe(200)
    }
  })

  it('L1 makes one document and one link when a sale is completed twice at once', async () => {
    const ctx = await connected()
    for (let round = 0; round < 20; round++) {
      const id = await openSale(ctx)
      const answers = await Promise.all(
        [1, 2, 3].map(() => ctx.api.post(`/orders/${id}/complete`, {})),
      )
      expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
      expect(await db.client.fiscalDocument.count({ where: { orderId: id } })).toBe(1)
      const won = answers.find((a) => a.status === 200)?.body
      expect(tokenOf(won)).toBe(await storedToken(id))
    }
  })

  it('L2 gives no link without a tax account', async () => {
    const ctx = await cafe({ target, pricesIncludeTax: true })
    const order = await sell(ctx)
    expect(order).toMatchObject({ status: 'COMPLETED', fiscal: null, documentPage: null })
    expect(await storedToken(order.id)).toBe(null)
  })

  it('L2 gives no link to a sale that is not complete', async () => {
    const ctx = await connected()
    const id = await openSale(ctx)
    expect((await get(ctx, id)).documentPage).toBe(null)
    expect(await storedToken(id)).toBe(null)
  })

  /** A paired register that sells offline and sends the sale later. */
  async function register(ctx: Cafe) {
    const created = await ctx.api.post('/terminals', {
      storeId: ctx.store.id,
      name: 'Counter',
      code: 'T1',
    })
    const paired = await call(
      null,
      'POST',
      '/v1/terminal/pair',
      { pairingCode: created.body.pairingCode },
      target,
    )
    const reg = ctx.t.as({ bearer: paired.body.token })
    const at = new Date().toISOString()
    const change = (type: string, payload: unknown) => ({
      id: uuidv7(),
      clientTs: at,
      type,
      payload,
    })
    return {
      push: (mutations: unknown[]) => reg.post('/sync/push', { mutations }),
      sale(number: string) {
        const orderId = uuidv7()
        return {
          orderId,
          mutations: [
            change('order.open', { orderId, number }),
            change('order.add_lines', {
              orderId,
              lines: [
                {
                  id: uuidv7(),
                  variantId: null,
                  itemName: ITEM,
                  variantName: null,
                  unitPriceMinor: PRICE,
                  quantity: 1,
                  taxRateBps: 0,
                  modifiers: [],
                },
              ],
            }),
            change('order.pay', {
              orderId,
              paymentId: uuidv7(),
              method: 'CASH',
              amountMinor: PRICE,
              tipMinor: 0,
            }),
            change('order.complete', { orderId, completedAt: at }),
          ],
        }
      },
    }
  }

  it('L3 links an offline sale, and keeps one whose invoice cannot be made', async () => {
    const ctx = await connected()
    const reg = await register(ctx)
    const sale = reg.sale('T1-0001')
    const pushed = await reg.push(sale.mutations)
    expect(pushed.status, JSON.stringify(pushed.body)).toBe(200)
    const order = await get(ctx, sale.orderId)
    expect(order.status, JSON.stringify(pushed.body)).toBe('COMPLETED')
    expect((await visit(order.documentPage.url)).status).toBe(200)

    authority.refuseSale = true
    const refused = reg.sale('T1-0002')
    await reg.push(refused.mutations)
    expect(await get(ctx, refused.orderId)).toMatchObject({
      status: 'COMPLETED',
      fiscal: null,
      documentPage: null,
    })
    expect(await storedToken(refused.orderId)).toBe(null)
  })

  it('L3 makes one link when a register sends a sale twice at once', async () => {
    const ctx = await connected()
    const reg = await register(ctx)
    for (let round = 0; round < 20; round++) {
      const sale = reg.sale(`T1-1${String(round).padStart(3, '0')}`)
      await Promise.all([reg.push(sale.mutations), reg.push(sale.mutations)])
      await reg.push(sale.mutations) // whatever lost the race is sent again
      expect(await db.client.fiscalDocument.count({ where: { orderId: sale.orderId } })).toBe(1)
      const order = await get(ctx, sale.orderId)
      expect(tokenOf(order)).toBe(await storedToken(sale.orderId))
      expect((await visit(order.documentPage.url)).status).toBe(200)
    }
  })

  it('L4 has no end: an old sale of a business that closed', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const then = new Date(Date.now() - 11 * 366 * 86_400_000)
    await db.client.order.update({
      where: { id: order.id },
      data: { openedAt: then, completedAt: then, createdAt: then },
    })
    await setDocument(order.id, { issuedAt: then, acceptedAt: then })
    expect((await ctx.api.del('/fiscal')).body.status).toBe('DISABLED')
    await db.client.tenant.update({
      where: { id: ctx.t.tenantId },
      data: { disabledAt: new Date() },
    })
    const page = await visit(order.documentPage.url)
    expect(page.status).toBe(200)
    const urls = fileUrls(order.documentPage.url, page.text)
    expect(urls).toHaveLength(2)
    for (const url of urls) expect((await visit(url)).status).toBe(200)
  })

  it('L5 uses the configured address, whatever host the order is read through', async () => {
    const app = createTestApp({
      fiscal: adapter,
      encryptionKey: KEY,
      documents: { url: () => 'https://docs.example.test/tala/documents/' },
    })
    const ctx = await connected({}, app)
    const order = await sell(ctx)
    const url = `https://docs.example.test/tala/documents/${await storedToken(order.id)}`
    expect(order.documentPage.url).toBe(url)
    const read = await call(
      ctx.t.owner.caller,
      'GET',
      `https://ops.example.test${ctx.t.base}/orders/${order.id}`,
      undefined,
      app,
    )
    expect(read.body.documentPage.url).toBe(url)
  })
})

describe('a manager can replace a link', () => {
  const replacements = (ctx: Cafe) =>
    db.client.auditLog.findMany({
      where: { tenantId: ctx.t.tenantId, action: 'order.document_link_replaced' },
    })

  it('N1 stops the old link at once', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const manager = ctx.t.as((await ctx.t.member('MANAGER')).caller)
    const replaced = await manager.post(`/orders/${order.id}/document-link`)
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200)
    expect(replaced.body.documentPage.url).not.toBe(order.documentPage.url)

    const old = await visit(order.documentPage.url)
    const unknown = await visit(`${PAGE}/${'0'.repeat(32)}`)
    expect([old.status, old.text]).toEqual([404, unknown.text])
    expect((await visit(replaced.body.documentPage.url)).status).toBe(200)

    const entries = await replacements(ctx)
    expect(entries).toMatchObject([
      { subjectType: 'order', subjectId: order.id, details: { number: order.number } },
    ])
    const log = JSON.stringify(entries)
    expect(log).not.toContain(tokenOf(order))
    expect(log).not.toContain(tokenOf(replaced.body))
  })

  it('N1 leaves one link when two managers ask at once', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    let last = tokenOf(order)
    for (let round = 1; round <= 20; round++) {
      const answers = await Promise.all([1, 2].map(() => newLink(ctx, order.id)))
      expect(answers.map((a) => a.status)).toEqual([200, 200])
      const stored = (await storedToken(order.id)) as string
      const given = answers.map((a) => tokenOf(a.body))
      expect(given).toContain(stored)
      for (const token of [last, ...given]) {
        const { status } = await visit(`${PAGE}/${token}`)
        expect(status).toBe(token === stored ? 200 : 404)
      }
      expect(await replacements(ctx)).toHaveLength(round * 2)
      last = stored
    }
  })

  it('N2 makes the first link of an older sale', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    await db.client.order.update({ where: { id: order.id }, data: { documentToken: null } })
    expect((await get(ctx, order.id)).documentPage).toBe(null)
    const made = await newLink(ctx, order.id)
    expect(made.status).toBe(200)
    expect((await visit(made.body.documentPage.url)).status).toBe(200)
  })

  it('N2 also when the only invoice is invalidated', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    await setDocument(order.id, { status: 'VOIDED' })
    await db.client.order.update({ where: { id: order.id }, data: { documentToken: null } })
    const made = await newLink(ctx, order.id)
    expect(made.body).toMatchObject({ fiscal: null, documentPage: { language: 'es' } })
    expect((await visit(made.body.documentPage.url)).status).toBe(200)
  })

  it('N3 refuses everyone else, and a sale without an invoice', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const kiosk = (await ctx.api.post('/stores', { name: 'Kiosk', slug: 'kiosk', currency: 'USD' }))
      .body
    const path = `/orders/${order.id}/document-link`
    const staff = ctx.t.as((await ctx.t.member('STAFF')).caller)
    const elsewhere = ctx.t.as((await ctx.t.member('MANAGER', [kiosk.id])).caller)
    const other = await connected()
    const open = await openSale(ctx)
    expect([
      (await staff.post(path)).status,
      (await elsewhere.post(path)).status,
      (await other.api.post(path)).status,
      (await call(other.t.owner.caller, 'POST', `${ctx.t.base}${path}`, {}, target)).status,
    ]).toEqual([403, 403, 404, 404])
    const none = await newLink(ctx, open)
    expect([none.status, none.body.error]).toEqual([
      409,
      { code: 'invalid_state', message: 'This sale has no tax document.' },
    ])
    expect(await storedToken(order.id)).toBe(tokenOf(order))
    expect(await storedToken(open)).toBe(null)
    expect(await replacements(ctx)).toEqual([])
  })
})

// ── an unknown link ─────────────────────────────────────────────────────────

describe('an unknown link tells nothing', () => {
  it('U1 answers the same for unknown, canceled and malformed', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    await newLink(ctx, order.id)
    const unknown = 'f'.repeat(32)
    const urls = [
      `${PAGE}/${unknown}`,
      order.documentPage.url,
      `${PAGE}/${unknown.slice(1)}`,
      `${PAGE}/${unknown}/pdf`,
      // And the rest below the address.
      `${PAGE}/${unknown}/json`,
      `${PAGE}/${unknown.toUpperCase()}`,
      `${PAGE}/${unknown}/xml`,
      `${PAGE}/${unknown}/`,
      `${PAGE}/%00${unknown}`,
      `${PAGE}/${encodeURIComponent('<script>alert(1)</script>')}`,
      PAGE,
    ]
    for (const language of ['es', 'en']) {
      const answers = await Promise.all(
        urls.map((url) => visit(url, { headers: { 'accept-language': language } })),
      )
      const seen = answers.map((a) => ({ ...a, headers: Object.fromEntries(a.headers) }))
      expect(seen[0]?.status).toBe(404)
      for (const answer of seen) expect(answer).toEqual(seen[0])
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const answer = await visit(urls[1] as string, { method })
      expect(answer.status).toBe(404)
      expectProtected(answer)
    }
  })

  it('U1 compares every digit of the link', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const token = tokenOf(order)
    const unknown = await visit(`${PAGE}/${'0'.repeat(32)}`)
    for (const file of ['', '/pdf', '/json']) {
      expect((await visit(`${PAGE}/${token}${file}`)).status).toBe(200)
      const answers = await Promise.all(
        Array.from(token, (digit, i) => {
          const wrong = token.slice(0, i) + (digit === '0' ? '1' : '0') + token.slice(i + 1)
          return visit(`${PAGE}/${wrong}${file}`)
        }),
      )
      expect(answers).toHaveLength(32)
      for (const [i, answer] of answers.entries()) {
        expect([answer.status, answer.text], `digit ${i + 1}${file}`).toEqual([404, unknown.text])
      }
    }
  })

  it('U2 does no database work for a malformed token', async () => {
    let opened = 0
    const app = createTestApp({
      fiscal: adapter,
      db: () => {
        opened++
        throw new Error('The database was used')
      },
    })
    for (const token of ['f'.repeat(31), 'f'.repeat(33), 'F'.repeat(32), `${'f'.repeat(31)}g`]) {
      for (const file of ['', '/pdf', '/json']) {
        expect((await visit(`${PAGE}/${token}${file}`, { app })).status).toBe(404)
      }
    }
    expect(opened).toBe(0)
  })
})

// ── the state ───────────────────────────────────────────────────────────────

const SAYS = {
  ready: 'Tu documento está listo.',
  waiting: 'Tu documento todavía no tiene el sello de la autoridad tributaria.',
  contingency: 'La autoridad tributaria no responde en este momento.',
  rejected: 'La autoridad tributaria no aceptó este documento.',
  voided: 'Este documento fue invalidado. No lo uses para tus impuestos.',
  closed: 'Este documento era una prueba y está cerrado.',
  test: 'Documento de prueba, sin validez legal.',
  correcting: 'El negocio está corrigiendo este documento.',
  replaces: 'Este documento reemplaza a uno anterior.',
}

describe('the page shows the state of the document', () => {
  /** The files answer as an unknown link, also for someone who makes up their address. */
  async function expectNoFiles(url: string, html: string) {
    expect(files(html)).toEqual([])
    const unknown = await visit(`${PAGE}/${'0'.repeat(32)}`)
    for (const file of ['pdf', 'json']) {
      const answer = await visit(`${url}/${file}`)
      expect([answer.status, answer.text]).toEqual([404, unknown.text])
    }
    expect(authority.copies).toEqual([])
  }

  it('S1 waits for the stamp', async () => {
    const ctx = await connected()
    const { id, documentPage } = await sell(ctx)
    for (const status of ['PENDING', 'MANUAL'] as const) {
      await setDocument(id, { status })
      const page = await visit(documentPage.url)
      expect(page.status).toBe(200)
      expect(page.text).toContain(SAYS.waiting)
      expect(page.text).toContain('Abre este enlace más tarde.')
      expect(page.text).toContain('Pendiente')
      expect(page.text).toContain('Revisar de nuevo')
      // Signed for sending by hand, and still without a stamp.
      if (status === 'MANUAL') await setDocument(id, { signed: 'header.body.signature' })
      await expectNoFiles(documentPage.url, page.text)
    }
  })

  it('S2 says that the authority does not answer', async () => {
    const ctx = await connected()
    const order = await sell(ctx)
    authority.answer = 'silent'
    await send(ctx)
    expect((await get(ctx, order.id)).fiscal.status).toBe('CONTINGENCY')
    const page = await visit(order.documentPage.url)
    expect(page.text).toContain(SAYS.contingency)
    await setDocument(order.id, { signed: 'header.body.signature' })
    await expectNoFiles(order.documentPage.url, page.text)
  })

  it('S3 gives both files when the document is accepted', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const page = await visit(order.documentPage.url)
    expect(page.text).toContain(SAYS.ready)
    expect(page.text).toContain('No lo compartas.')
    // The page itself doesn't make the files.
    expect(authority.copies).toEqual([])
    const [pdf, json] = await Promise.all(
      fileUrls(order.documentPage.url, page.text).map((url) => visit(url)),
    )
    const code = order.fiscal.externalId
    expect(pdf?.status).toBe(200)
    expect(pdf?.text).toBe(`%PDF-1.7 ${code}`)
    expect(pdf?.headers.get('content-type')).toBe('application/pdf')
    expect(pdf?.headers.get('content-disposition')).toBe(`attachment; filename="${code}.pdf"`)
    expect(json?.status).toBe(200)
    expect(JSON.parse(json?.text ?? '')).toMatchObject({ code, stamp: STAMP })
    expect(json?.headers.get('content-type')).toBe('application/json')
    expect(json?.headers.get('content-disposition')).toBe(`attachment; filename="${code}.json"`)
  })

  it('S4 says that a rejected document needs a correction, without the reasons', async () => {
    const ctx = await connected()
    const order = await sell(ctx)
    authority.answer = 'reject'
    await send(ctx)
    expect((await get(ctx, order.id)).fiscal).toMatchObject({
      status: 'REJECTED',
      lastError: REASON,
    })
    const page = await visit(order.documentPage.url)
    expect(page.status).toBe(200)
    expect(page.text).toContain(SAYS.rejected)
    expect(page.text).not.toContain('PRIVATE')
    await expectNoFiles(order.documentPage.url, page.text)
  })

  it('S5 warns about an invalidated document, and still gives its files', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    expect((await ctx.api.post(`/fiscal-documents/${order.fiscal.id}/invalidate`, {})).status).toBe(
      200,
    )
    const now = await get(ctx, order.id)
    expect(now).toMatchObject({ fiscal: null, documentPage: order.documentPage })
    const page = await visit(order.documentPage.url)
    expect(page.status).toBe(200)
    expect(page.text).toContain(SAYS.voided)
    expect(page.text).not.toContain(SAYS.ready)
    expect(page.text).toMatch(/PDF \(invalidado\)/)
    expect(page.text).toMatch(/JSON \(invalidado\)/)
    const urls = fileUrls(order.documentPage.url, page.text)
    expect(urls).toHaveLength(2)
    expect(page.text.indexOf(SAYS.voided)).toBeLessThan(page.text.indexOf('/pdf'))
    for (const url of urls) expect((await visit(url)).status).toBe(200)

    authority.copies = []
    await setDocument(order.id, { stamp: null })
    await expectNoFiles(order.documentPage.url, (await visit(order.documentPage.url)).text)
  })

  it('S6 shows the valid document during a reissue, and the replacement after it', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const original = order.fiscal
    const { url } = order.documentPage
    const reissue = (id: string) => ctx.api.post(`/fiscal-documents/${id}/reissue`, {})

    for (const [answer, status] of [
      ['silent', 'CONTINGENCY'],
      ['reject', 'REJECTED'],
    ] as const) {
      authority.answer = answer
      const replacement = (await reissue(original.id)).body
      expect(replacement).toMatchObject({ status, relatedId: original.id })
      const page = await visit(url)
      expect(page.text).toContain(original.externalId)
      expect(page.text).not.toContain(replacement.externalId)
      expect(page.text).toContain(SAYS.ready)
      expect(page.text).toContain(SAYS.correcting)
      const [pdf] = fileUrls(url, page.text)
      expect((await visit(pdf as string)).text).toContain(original.externalId)
      await db.client.fiscalDocument.delete({ where: { id: replacement.id } })
    }

    authority.answer = 'accept'
    const replacement = (await reissue(original.id)).body
    const after = await get(ctx, order.id)
    expect(after.fiscal.id).toBe(replacement.id)
    expect(after.documentPage.url).toBe(url)
    const page = await visit(url)
    expect(page.text).toContain(replacement.externalId)
    expect(page.text).not.toContain(original.externalId)
    expect(page.text).toContain(SAYS.replaces)
    expect(page.text).not.toContain(SAYS.correcting)
    const [pdf] = fileUrls(url, page.text)
    expect((await visit(pdf as string)).text).toBe(`%PDF-1.7 ${replacement.externalId}`)
  })

  it('S6 always shows a valid document while a reissue runs', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const { url } = order.documentPage
    for (let round = 0; round < 20; round++) {
      const { fiscal } = await get(ctx, order.id)
      const [reissued, link, ...pages] = await Promise.all([
        ctx.api.post(`/fiscal-documents/${fiscal.id}/reissue`, {}),
        get(ctx, order.id),
        ...[1, 2, 3, 4].map(() => visit(url)),
      ])
      expect(reissued.status, JSON.stringify(reissued.body)).toBe(200)
      expect(link.documentPage.url).toBe(url)
      for (const page of pages) {
        expect(page.status).toBe(200)
        expect(page.text).toContain(SAYS.ready)
        expect(files(page.text)).toHaveLength(2)
      }
      expect((await visit(url)).text).toContain(reissued.body.externalId)
    }
  })

  it('S7 says that a closed document was a test', async () => {
    const ctx = await connected()
    const order = await sell(ctx)
    expect((await ctx.api.put('/fiscal', { production: true })).body.closedTestDocuments).toBe(1)
    const page = await visit(order.documentPage.url)
    expect(page.status).toBe(200)
    expect(page.text).toContain(SAYS.closed)
    expect(page.text).toContain(SAYS.test)
    await expectNoFiles(order.documentPage.url, page.text)
  })

  it('S8 marks a test document in each state', async () => {
    const ctx = await connected()
    const { id, documentPage } = await accepted(ctx)
    for (const status of [
      'PENDING',
      'MANUAL',
      'CONTINGENCY',
      'REJECTED',
      'ACCEPTED',
      'VOIDED',
      'CLOSED',
    ] as const) {
      await setDocument(id, { status })
      expect((await visit(documentPage.url)).text, status).toContain(SAYS.test)
    }
    const live = await connected({ production: true })
    const sold = await accepted(live)
    expect((await visit(sold.documentPage.url)).text).not.toContain(SAYS.test)
  })

  it('S9 gives the files of the other environment, to an adapter that cannot sign in', async () => {
    for (const production of [true, false]) {
      const ctx = await connected({ production })
      const order = await accepted(ctx)
      expect((await ctx.api.put('/fiscal', { production: !production })).status).toBe(200)
      // A sign-in of the new environment is kept: the customer's copy must not get it.
      await db.client.fiscalAccount.update({
        where: { tenantId: ctx.t.tenantId },
        data: { session: 'kept', sessionExpiresAt: new Date(Date.now() + 3_600_000) },
      })
      authority.copies = []
      const page = await visit(order.documentPage.url)
      const urls = fileUrls(order.documentPage.url, page.text)
      expect(urls).toHaveLength(2)
      for (const url of urls) expect((await visit(url)).status).toBe(200)
      const copy = { production, secrets: 'refused', session: null }
      expect(authority.copies).toEqual([copy, copy])
    }
  })

  it('F2 answers as an unknown link when there are no files to give', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const { url } = order.documentPage
    const unknown = await visit(`${PAGE}/${'0'.repeat(32)}/pdf`)
    const same = async () => {
      for (const file of ['pdf', 'json']) {
        const answer = await visit(`${url}/${file}`)
        expect([answer.status, answer.text]).toEqual([404, unknown.text])
      }
    }
    authority.noFiles = true
    await same()
    authority.noFiles = false
    await setDocument(order.id, { stamp: null })
    await same()
    await setDocument(order.id, { stamp: STAMP, signed: null })
    await same()
    expect(files((await visit(url)).text)).toEqual([])
  })
})

// ── privacy ─────────────────────────────────────────────────────────────────

describe('the page protects personal data', () => {
  const withBuyer = async (ctx: Cafe) => (await ctx.api.post('/customers', BUYER)).body.id as string

  /** A database whose order lookup fails as Prisma does: with the query in the message. */
  const failing = (e: Cloudflare.Env): TalaDb => {
    const real = testDb(e)
    const order = new Proxy(real.client.order, {
      get: () => (args: unknown) => {
        const error = new Error(`Invalid invocation: ${JSON.stringify(args)}`)
        error.name = 'PrismaClientKnownRequestError'
        return Promise.reject(Object.assign(error, { code: 'P2010' }))
      },
    })
    const client = new Proxy(real.client, {
      get: (t, name) => (name === 'order' ? order : Reflect.get(t, name, t)),
    })
    return new Proxy(real, {
      get: (t, name) => (name === 'client' ? client : Reflect.get(t, name, t)),
    })
  }

  it('V1 shows nothing about the customer, the items or the amounts', async () => {
    const ctx = await connected()
    const order = await accepted(ctx, await withBuyer(ctx))
    const stored = await db.client.fiscalDocument.findFirstOrThrow({ where: { orderId: order.id } })
    expect(JSON.stringify(stored.document)).toContain(BUYER.name)
    for (const lang of ['es', 'en']) {
      const { text } = await visit(`${order.documentPage.url}?lang=${lang}`)
      for (const secret of [...Object.values(BUYER), ITEM, '543.21', '543,21', String(PRICE)]) {
        expect(text).not.toContain(secret)
      }
      expect(text).toContain('Test Café')
      expect(text).toContain('Comprobante de prueba')
    }
  })

  it('V1 shows nothing about the customer in any state', async () => {
    const ctx = await connected()
    const { id, documentPage } = await accepted(ctx, await withBuyer(ctx))
    for (const status of [
      'PENDING',
      'MANUAL',
      'CONTINGENCY',
      'REJECTED',
      'ACCEPTED',
      'VOIDED',
      'CLOSED',
    ] as const) {
      await setDocument(id, { status })
      for (const lang of ['es', 'en']) {
        const page = await visit(`${documentPage.url}?lang=${lang}`)
        expect(page.status).toBe(200)
        for (const secret of [...Object.values(BUYER), ITEM, '543.21', '543,21', String(PRICE)]) {
          expect(page.text, `${status} ${lang}`).not.toContain(secret)
        }
      }
    }
  })

  it('V2 protects each answer: page, files, 404, 429 and 500', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const { url } = order.documentPage
    const from = ip()
    const many = await Promise.all(Array.from({ length: 61 }, () => visit(url, { from })))
    const answers = {
      page: await visit(url),
      pdf: await visit(`${url}/pdf`),
      json: await visit(`${url}/json`),
      head: await visit(url, { method: 'HEAD' }),
      unknown: await visit(`${PAGE}/${'0'.repeat(32)}`),
      many: many.find((a) => a.status === 429),
      failed: await visit(url, { app: createTestApp({ fiscal: adapter, db: failing }) }),
    }
    expect(Object.values(answers).map((a) => a?.status)).toEqual([
      200, 200, 200, 200, 404, 429, 500,
    ])
    for (const answer of Object.values(answers)) expectProtected(answer as { headers: Headers })
  })

  it('V2 protects the 500 of a database that cannot be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createTestApp({
      fiscal: adapter,
      db: () => {
        throw new Error('No connection string')
      },
    })
    const answer = await visit(`${PAGE}/${'0'.repeat(32)}`, { app })
    expect(answer.status).toBe(500)
    expect(answer.headers.get('content-type')).toContain('text/html')
    expectProtected(answer)
  })

  it('V3 loads nothing, and links only to the authority', async () => {
    const ctx = await connected()
    const { id, documentPage } = await accepted(ctx)
    for (const { html } of await everyPage(id, documentPage.url)) {
      expect(html).not.toMatch(/<(script|iframe|form|img|object|embed|base)\b/i)
      expect(html).not.toMatch(/rel="?stylesheet|@import|url\(|http-equiv|\son\w+=/i)
      const external = [...html.matchAll(/<a\b[^>]*href="(?:https?:)?\/\/[^>]*>/gi)].map(
        (m) => m[0],
      )
      for (const link of external) {
        expect(link).toContain(`href="${LOOKUP}`)
        expect(link).toContain('rel="noopener noreferrer"')
      }
      // No address of a different host outside those links.
      expect(html.split(/https?:\/\//).length - 1).toBe(external.length)
    }
    expect((await visit(documentPage.url)).text).toContain(`href="${LOOKUP}`)
  })

  it('V4 keeps the token out of errors and logs', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const token = tokenOf(order)
    const said: unknown[][] = []
    for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => {
        said.push(args)
      })
    }
    const app = createTestApp({ fiscal: adapter, db: failing })
    for (const url of [order.documentPage.url, `${order.documentPage.url}/pdf`]) {
      const page = await visit(url, { app })
      expect(page.status).toBe(500)
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(page.text).toContain('Algo salió mal.')
      expect(page.text).not.toContain(token)
      expect(page.text).not.toMatch(/invocation|P2010|Prisma/)
    }
    // Something for the operator, and only the name and the code.
    expect(said).toEqual([
      ['tala: document page failed', 'PrismaClientKnownRequestError', 'P2010'],
      ['tala: document page failed', 'PrismaClientKnownRequestError', 'P2010'],
    ])
    // The normal answers log nothing.
    said.length = 0
    await visit(order.documentPage.url)
    await visit(`${order.documentPage.url}/json`)
    await visit(`${PAGE}/${token.replace(/./, 'z')}`)
    expect(said).toEqual([])
  })

  it('V5 gives the token only as the link of one order', async () => {
    const ctx = await connected()
    const order = await accepted(ctx, await withBuyer(ctx))
    const tokens = [tokenOf(order)]
    const replaced = (await newLink(ctx, order.id)).body
    tokens.push(tokenOf(replaced))
    expect(Object.keys(replaced)).not.toContain('documentToken')
    expect(JSON.stringify({ ...replaced, documentPage: null })).not.toContain(tokens[1])

    // The answers drop what the contract doesn't name; the row's own field stops before that.
    const inside = await getOrder(
      {
        ...checkoutContext(db, ctx.t.tenantId, {
          payments: [],
          encryptionKey: KEY,
          events: [],
          fiscal: adapter,
        }),
        documentBase: 'https://pos.example.test/documents',
      },
      order.id,
    )
    expect(inside).not.toHaveProperty('documentToken')
    expect(inside.documentPage?.url).toBe(`https://pos.example.test/documents/${tokens[1]}`)

    const list = await ctx.api.get('/orders')
    expect(list.body.data[0].id).toBe(order.id)
    expect(list.body.data[0]).not.toHaveProperty('documentPage')
    const elsewhere = {
      list: list.body,
      csv: await ctx.api.raw('/orders/export'),
      documents: (await ctx.api.get('/fiscal-documents')).body,
      document: (await ctx.api.get(`/fiscal-documents/${order.fiscal.id}`)).body,
      audit: (await ctx.api.get('/audit-log')).body,
      events: await db.client.domainEvent.findMany({ where: { orderId: order.id } }),
      auditRows: await db.client.auditLog.findMany({ where: { tenantId: ctx.t.tenantId } }),
      changes: (await db.client.changeLog.findMany({ where: { tenantId: ctx.t.tenantId } })).map(
        (c) => JSON.stringify(c, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
      ),
    }
    expect(elsewhere.csv).toContain(order.number)
    expect(elsewhere.events.length).toBeGreaterThan(0)
    for (const [where, value] of Object.entries(elsewhere)) {
      const text = JSON.stringify(value)
      for (const token of tokens) expect(text, where).not.toContain(token)
    }
  })

  it("V6 gives only the document of the link's own sale", async () => {
    const one = await connected()
    const two = await connected()
    const sales = [await accepted(one), await accepted(one), await accepted(two)]
    const codes: string[] = sales.map((s) => s.fiscal.externalId)
    for (const sale of sales) {
      const own = sale.fiscal.externalId as string
      const { url } = sale.documentPage
      const page = await visit(url)
      const answers = [
        page,
        ...(await Promise.all(fileUrls(url, page.text).map((file) => visit(file)))),
      ]
      expect(answers).toHaveLength(3)
      for (const { text } of answers) {
        expect(codes.filter((code) => text.includes(code))).toEqual([own])
      }
    }
  })

  it('V7 changes nothing with a visit', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    const snapshot = async () => {
      const where = { tenantId: ctx.t.tenantId }
      return {
        orders: await db.client.order.findMany({ where }),
        documents: await db.client.fiscalDocument.findMany({ where, orderBy: { id: 'asc' } }),
        events: await db.client.domainEvent.findMany({ where, orderBy: { id: 'asc' } }),
        audit: await db.client.auditLog.findMany({ where, orderBy: { id: 'asc' } }),
        account: await db.client.fiscalAccount.findMany({ where }),
      }
    }
    const before = await snapshot()
    const page = await visit(order.documentPage.url)
    for (const url of fileUrls(order.documentPage.url, page.text)) {
      expect((await visit(url)).status).toBe(200)
    }
    expect(await snapshot()).toEqual(before)
  })

  it('V8 limits how often one address asks', async () => {
    const ctx = await connected()
    const { documentPage } = await accepted(ctx)
    for (const [path, max] of [
      ['', 60],
      ['/pdf', 30],
    ] as const) {
      const from = ip()
      const url = `${documentPage.url}${path}`
      for (let i = 0; i < max; i++) expect((await visit(url, { from })).status).toBe(200)
      const next = await visit(url, { from })
      expect(next.status).toBe(429)
      expect(Number(next.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(next.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(next.text).toContain('Demasiadas solicitudes. Espera un minuto.')
      // A different address isn't limited, and the two limits are apart.
      expect((await visit(url)).status).toBe(200)
      const other = path ? documentPage.url : `${documentPage.url}/json`
      expect((await visit(other, { from })).status).toBe(200)
    }
    // JSON and PDF count together.
    const from = ip()
    for (let i = 0; i < 15; i++) {
      await visit(`${documentPage.url}/pdf`, { from })
      await visit(`${documentPage.url}/json`, { from })
    }
    expect((await visit(`${documentPage.url}/json`, { from })).status).toBe(429)
    const keys = await db.client.$queryRaw<{ key: string }[]>`SELECT key FROM tala_auth.rate_limit`
    expect(keys.filter((k) => k.key.includes(tokenOf({ documentPage })))).toEqual([])
  })

  it('V8 takes the address only from Cloudflare, not from a header that anyone can send', async () => {
    const ctx = await connected()
    const url = `${(await accepted(ctx)).documentPage.url}/json`
    const forged = (address: string) => ({
      'x-forwarded-for': address,
      'x-real-ip': address,
      'true-client-ip': address,
      forwarded: `for="[${address}]"`,
    })
    const from = ip()
    for (let i = 0; i < 30; i++) {
      expect((await visit(url, { from, headers: forged(ip()) })).status).toBe(200)
    }
    expect((await visit(url, { from, headers: forged(ip()) })).status).toBe(429)
    // And nobody can use up the limit of a different address.
    expect((await visit(url, { headers: forged(from) })).status).toBe(200)
    expect(clientIp(new Headers(forged(ip())))).toBe('unknown')
  })

  it('V8 counts exactly when requests come at once', async () => {
    const ctx = await connected()
    const { documentPage } = await accepted(ctx)
    for (let round = 0; round < 20; round++) {
      const from = ip()
      const answers = await Promise.all(
        Array.from({ length: 35 }, () => visit(`${documentPage.url}/json`, { from })),
      )
      expect(answers.filter((a) => a.status === 200)).toHaveLength(30)
      expect(answers.filter((a) => a.status === 429)).toHaveLength(5)
    }
  })
})

// ── for each customer ───────────────────────────────────────────────────────

/** Every page there is: each state, the additions, and the errors. */
async function everyPage(orderId: string, url: string) {
  const pages: { name: string; html: string }[] = []
  for (const status of [
    'PENDING',
    'MANUAL',
    'CONTINGENCY',
    'REJECTED',
    'VOIDED',
    'CLOSED',
    'ACCEPTED',
  ] as const) {
    await setDocument(orderId, { status })
    for (const lang of ['es', 'en']) {
      const page = await visit(`${url}?lang=${lang}`)
      expect(page.status).toBe(200)
      pages.push({ name: `${status} ${lang}`, html: page.text })
    }
  }
  pages.push({ name: '404', html: (await visit(`${PAGE}/${'0'.repeat(32)}`)).text })
  const from = ip()
  for (let i = 0; i < 60; i++) await visit(`${PAGE}/${'0'.repeat(32)}`, { from })
  const many = await visit(`${PAGE}/${'0'.repeat(32)}`, { from })
  expect(many.status).toBe(429)
  pages.push({ name: '429', html: many.text })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const broken = createTestApp({
    fiscal: adapter,
    db: () => {
      throw new Error('down')
    },
  })
  const failed = await visit(`${PAGE}/${'0'.repeat(32)}`, { app: broken })
  expect(failed.status).toBe(500)
  pages.push({ name: '500', html: failed.text })
  return pages
}

describe('each customer can use the page', () => {
  it('T1 speaks the language that the customer asks for', async () => {
    const ctx = await connected()
    const { url } = (await accepted(ctx)).documentPage
    const language = async (query: string, accept?: string, app: TestApp = target) => {
      const { text } = await visit(`${url}${query}`, {
        app,
        ...(accept === undefined ? {} : { headers: { 'accept-language': accept } }),
      })
      const lang = /<html lang="([^"]+)">/.exec(text)?.[1]
      expect(text).toContain(lang === 'es' ? 'Tu documento está listo.' : 'Your document is ready.')
      expect(text).toContain(
        lang === 'es' ? '<title>Documento tributario</title>' : '<title>Tax document</title>',
      )
      // And a link to the other one.
      expect(text).toContain(lang === 'es' ? 'href="?lang=en"' : 'href="?lang=es"')
      return lang
    }
    expect(await language('?lang=en')).toBe('en')
    expect(await language('?lang=en', 'es-SV')).toBe('en')
    expect(await language('', 'es-SV')).toBe('es')
    expect(await language('')).toBe('es')
    expect(await language('', 'en-US,en;q=0.9,es;q=0.8')).toBe('en')
    expect(await language('', 'fr-FR, es;q=0.5, en;q=0.7')).toBe('en')
    expect(await language('', 'en;q=0, es;q=0.1')).toBe('es')
    expect(await language('?lang=fr', 'de, *;q=0.5')).toBe('es')
    expect(await language('?lang=%3Cscript%3E', 'en')).toBe('en')
    const { language: _, ...silent } = adapter
    expect(await language('', undefined, createTestApp({ fiscal: silent }))).toBe('en')
  })

  it('T2 has a clear structure in each state', async () => {
    const ctx = await connected()
    const { id, documentPage } = await accepted(ctx)
    for (const { name, html } of await everyPage(id, documentPage.url)) {
      expect(html.match(/<main\b/g), name).toHaveLength(1)
      expect(html.match(/<h1\b/g), name).toHaveLength(1)
      expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1">/)
      expect(html).toMatch(/<meta name="robots" content="noindex, nofollow, noarchive">/)
      expect(html).not.toMatch(/og:|<meta name="description"/)
      const state = /<p class="state">([^<]+)<\/p>/.exec(html)?.[1]
      expect(state?.length, name).toBeGreaterThan(20)
      if (/^\d/.test(name)) continue
      expect(html).toMatch(/<h1 lang="es">Comprobante de prueba<\/h1>/)
      expect(html).toMatch(/<dl lang="es">[\s\S]*Sello de recepción[\s\S]*<\/dl>/)
      for (const [, type, label] of html.matchAll(/<a\b[^>]*\/(pdf|json)[^>]*>([^<]+)<\/a>/g)) {
        expect(label?.toLowerCase()).toContain(type)
      }
      expect(files(html)).toHaveLength(/^(ACCEPTED|VOIDED)/.test(name) ? 2 : 0)
    }
  })

  it('T2 escapes each value', async () => {
    const ctx = await connected()
    const order = await accepted(ctx)
    await db.client.tenant.update({
      where: { id: ctx.t.tenantId },
      data: { name: `<script>alert("1")</script> & 'Hijos'` },
    })
    await setDocument(order.id, { externalId: `"><img src=x onerror=alert(1)>${uuidv7()}` })
    const { text } = await visit(order.documentPage.url)
    expect(text).toContain(
      '&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt; &amp; &#39;Hijos&#39;',
    )
    expect(text).not.toMatch(/<script|<img/)
    // And the name of a file can't add a header or a path.
    const file = await visit(`${order.documentPage.url}/pdf`)
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename="[\w.-]+"$/)
  })
})
