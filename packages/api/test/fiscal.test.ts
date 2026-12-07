import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import {
  createTalaConsumer,
  type FiscalAdapter,
  FiscalError,
  type QueueMessage,
  type StoredDocument,
  sweepFiscal,
  type Transmission,
} from '../src/index.js'
import { cafe } from './fixtures.js'
import { createTestApp, testDb } from './helpers.js'

const KEY = btoa('k'.repeat(32))
const db = testDb(env)

/** A tax authority in memory: accepts, rejects or is down. */
const authority = {
  mode: 'up' as 'up' | 'down' | 'reject',
  received: [] as string[],
  batches: new Map<string, string[]>(),
  invalidated: [] as string[],
}

const transmission = (doc: StoredDocument): Transmission => {
  if (authority.mode === 'down') return { status: 'UNREACHABLE', message: 'timeout', signed: null }
  if (authority.mode === 'reject') {
    return {
      status: 'REJECTED',
      message: 'Buyer tax id unknown',
      signed: 'sig',
      response: { code: '009' },
    }
  }
  authority.received.push(doc.externalId)
  return {
    status: 'ACCEPTED',
    stamp: `STAMP-${doc.externalId.slice(0, 8)}`,
    signed: 'sig',
    response: {},
  }
}

const adapter: FiscalAdapter = {
  id: 'test-tax',
  label: 'Test tax authority',
  kinds: { 'test:invoice': 'Invoice', 'test:business': 'Business invoice' },
  forms: {
    account: [{ key: 'issuerId', label: 'Issuer id', type: 'text', required: true }],
    taxProfile: [{ key: 'taxId', label: 'Tax id', type: 'text', required: true }],
  },
  async setup(settings, current) {
    if (typeof settings.issuerId !== 'string') throw new Error('The issuer id is required')
    return {
      config: { issuerId: settings.issuerId },
      ...(typeof settings.password === 'string'
        ? { secrets: { password: settings.password } }
        : {}),
      production: settings.production === true,
      ...(current ? {} : {}),
    }
  },
  async check(account) {
    if ((await account.secrets()).password !== 'right') throw new Error('Wrong password')
  },
  storeSettings(input) {
    if (input.code !== undefined && !/^S\d+$/.test(String(input.code))) {
      throw new Error('The store code is S and digits')
    }
    return { code: input.code ?? null }
  },
  validateTaxProfile(profile) {
    if (profile.taxId.length < 9) throw new Error('The tax id has at least 9 digits')
  },
  async issue(sale, _account, ctx) {
    const kind = sale.taxProfile ? 'test:business' : 'test:invoice'
    if (sale.lines.some((l) => l.description.includes('Forbidden'))) {
      throw new FiscalError('This item cannot be invoiced')
    }
    const number = ctx.identity?.number ?? `${kind}-${await ctx.sequence(kind)}`
    const externalId = ctx.identity?.externalId ?? crypto.randomUUID()
    return {
      kind,
      number,
      externalId,
      document: {
        lines: sale.lines,
        payments: sale.payments,
        buyer: sale.taxProfile?.taxId ?? null,
        store: sale.store.fiscal,
      },
      qrUrl: `https://tax.test/${externalId}`,
    }
  },
  async transmit(doc) {
    return transmission(doc)
  },
  async sign(doc) {
    return `signed:${doc.externalId}`
  },
  downloads(doc) {
    return [
      {
        filename: 'request.json',
        contentType: 'application/json',
        body: JSON.stringify({ documento: `signed:${doc.externalId}` }),
      },
      {
        filename: 'document.json',
        contentType: 'application/json',
        body: JSON.stringify(doc.document),
      },
    ]
  },
  parseResponse(response) {
    const r = response as { estado?: string; sello?: string; mensaje?: string }
    if (r.estado === 'OK' && r.sello)
      return { status: 'ACCEPTED', stamp: r.sello, signed: '', response }
    if (r.estado === 'NO')
      return { status: 'REJECTED', message: r.mensaje ?? 'Rejected', signed: null, response }
    throw new Error("That isn't the authority's answer")
  },
  testRequirements: [
    { kind: 'test:invoice', label: 'Invoices', count: 3 },
    { kind: 'test:invalidation', label: 'Invalidations', count: 1 },
  ],
  async invalidate(doc, request) {
    const event = {
      kind: 'test:invalidation',
      number: null,
      externalId: crypto.randomUUID(),
      document: {
        of: doc.externalId,
        reason: request.reason,
        replacement: request.replacement?.externalId ?? null,
      },
      qrUrl: null,
    }
    if (request.send === false) {
      return { event, transmission: { status: 'NOT_SENT', signed: `signed:${event.externalId}` } }
    }
    if (authority.mode === 'down') {
      return { event, transmission: { status: 'UNREACHABLE', message: 'timeout', signed: null } }
    }
    authority.invalidated.push(doc.externalId)
    return {
      event,
      transmission: { status: 'ACCEPTED', stamp: 'VOID', signed: 'sig', response: {} },
    }
  },
  contingency: {
    async defer(doc) {
      return { document: { ...(doc.document as object), deferred: true } }
    },
    async report(docs) {
      const event = {
        kind: 'test:contingency',
        number: null,
        externalId: crypto.randomUUID(),
        document: { docs: docs.map((d) => d.externalId) },
        qrUrl: null,
      }
      if (authority.mode === 'down') {
        return { event, transmission: { status: 'UNREACHABLE', message: 'down', signed: null } }
      }
      return {
        event,
        transmission: { status: 'ACCEPTED', stamp: 'EVENT', signed: 'sig', response: {} },
      }
    },
    async send(docs) {
      const batch = crypto.randomUUID()
      authority.batches.set(
        batch,
        docs.map((d) => d.externalId),
      )
      return { batch, signed: Object.fromEntries(docs.map((d) => [d.id, 'sig'])) }
    },
    async results(batch) {
      const ids = authority.batches.get(batch) ?? []
      return Object.fromEntries(
        ids.map((id) => [
          id,
          { status: 'ACCEPTED', stamp: `STAMP-${id.slice(0, 8)}`, signed: 'sig', response: {} },
        ]),
      )
    },
  },
  receipt(doc) {
    return {
      lines: [
        { label: 'Number', value: doc.number ?? '' },
        { label: 'Stamp', value: doc.stamp ?? 'pending' },
      ],
      qrUrl: `https://tax.test/${doc.externalId}`,
    }
  },
  exports: {
    sales: {
      label: 'Sales book',
      run(docs, month) {
        return {
          filename: `sales-${month}.csv`,
          contentType: 'text/csv',
          body: ['number', ...docs.map((d) => d.number)].join('\n'),
        }
      },
    },
  },
}

const target = createTestApp({ fiscal: adapter, encryptionKey: KEY })
const services = { fiscal: adapter, encryptionKey: KEY }
const consumer = createTalaConsumer<Cloudflare.Env>({
  db: testDb,
  fiscal: adapter,
  encryptionKey: KEY,
})

/** Run the queue consumer over an order's unprocessed events. */
async function processEvents(orderId: string) {
  const rows = await db.client.domainEvent.findMany({
    where: { orderId, processedAt: null },
    orderBy: { id: 'asc' },
  })
  const messages: QueueMessage[] = rows.map((r) => ({
    body: { eventId: r.id },
    attempts: 1,
    ack: () => {},
    retry: () => {},
  }))
  await consumer({ messages }, env)
}

async function connected() {
  authority.mode = 'up'
  const ctx = await cafe({ target, pricesIncludeTax: true })
  const res = await ctx.api.put('/fiscal', { issuerId: 'ISSUER-1', password: 'right' })
  expect(res.status).toBe(200)
  return ctx
}

async function sale(
  ctx: Awaited<ReturnType<typeof cafe>>,
  complete: Record<string, unknown> = {},
  lines: unknown[] = [{ variantId: ctx.ids.croissant, quantity: 2 }],
) {
  const { api, store } = ctx
  const order = (await api.post('/orders', { storeId: store.id, lines })).body
  await api.post(`/orders/${order.id}/payments`, { method: 'CASH', amountMinor: order.totalMinor })
  const done = await api.post(`/orders/${order.id}/complete`, complete)
  return done
}

describe('the fiscal account', () => {
  it('connects, keeps secrets encrypted and never returns them, and checks the connection', async () => {
    const { api, t } = await cafe({ target })
    expect((await api.get('/fiscal')).body).toMatchObject({
      status: 'NOT_SET_UP',
      adapter: 'test-tax',
    })
    expect((await api.put('/fiscal', {})).status).toBe(400)
    const res = await api.put('/fiscal', { issuerId: 'X', password: 'wrong' })
    expect(res.body).toMatchObject({
      status: 'ACTIVE',
      config: { issuerId: 'X' },
      hasSecrets: true,
    })
    expect(JSON.stringify(res.body)).not.toContain('wrong')
    const row = await db.client.fiscalAccount.findFirstOrThrow({ where: { tenantId: t.tenantId } })
    expect(row.credentials).toMatch(/^v1\./)
    expect((await api.post('/fiscal/check')).body).toEqual({ ok: false, message: 'Wrong password' })
    // Updating settings keeps the secret unless a new one is given.
    await api.put('/fiscal', { issuerId: 'Y' })
    expect((await api.post('/fiscal/check')).body.ok).toBe(false)
    await api.put('/fiscal', { issuerId: 'Y', password: 'right' })
    expect((await api.post('/fiscal/check')).body.ok).toBe(true)

    const staff = t.as((await t.member('STAFF')).caller)
    expect((await staff.get('/fiscal')).status).toBe(200) // the register needs its forms
    expect((await staff.put('/fiscal', { issuerId: 'Z' })).status).toBe(403)
    expect(
      (await t.as((await t.member('MANAGER')).caller).put('/fiscal', { issuerId: 'Z' })).status,
    ).toBe(403)
  })

  it("isn't there when the deployment has no fiscal adapter", async () => {
    const { api } = await cafe()
    expect((await api.get('/fiscal')).status).toBe(404)
  })

  it('validates store settings through the adapter', async () => {
    const { api, store } = await connected()
    expect((await api.patch(`/stores/${store.id}`, { fiscal: { code: 'bad' } })).status).toBe(400)
    const ok = await api.patch(`/stores/${store.id}`, { fiscal: { code: 'S1' } })
    expect(ok.body.fiscal).toEqual({ code: 'S1' })
  })
})

describe('issuing and sending', () => {
  it('issues a document with the sale, sends it in the background, and shows it on the order', async () => {
    const ctx = await connected()
    const done = await sale(ctx)
    expect(done.status).toBe(200)
    expect(done.body.fiscal).toMatchObject({
      kind: 'test:invoice',
      label: 'Invoice',
      number: 'test:invoice-1',
      status: 'PENDING',
      qrUrl: expect.stringMatching(/^https:\/\/tax\.test\//),
    })
    const doc = await db.client.fiscalDocument.findFirstOrThrow({
      where: { orderId: done.body.id },
    })
    expect(doc.document).toMatchObject({
      lines: [
        {
          description: 'Croissant Regular',
          quantity: 2,
          grossMinor: 700,
          taxMinor: 53,
          taxRateBps: 825,
        },
      ],
      payments: [{ method: 'CASH', amountMinor: 700 }],
    })

    await processEvents(done.body.id)
    const order = (await ctx.api.get(`/orders/${done.body.id}`)).body
    expect(order.fiscal).toMatchObject({
      status: 'ACCEPTED',
      stamp: expect.stringMatching(/^STAMP-/),
      receipt: [
        { label: 'Number', value: 'test:invoice-1' },
        { label: 'Stamp', value: expect.stringMatching(/^STAMP-/) },
      ],
    })
    expect((await sale(ctx)).body.fiscal.number).toBe('test:invoice-2')
  })

  it('never repeats a number under concurrent sales', async () => {
    const ctx = await connected()
    // Untracked custom lines: stock doesn't limit the sales.
    const line = [{ name: 'Gift card', unitPriceMinor: 500 }]
    const results = await Promise.all(Array.from({ length: 6 }, () => sale(ctx, {}, line)))
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200))
    const numbers = results.map((r) => r.body.fiscal.number).sort()
    expect(new Set(numbers).size).toBe(6)
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6].map((n) => `test:invoice-${n}`).sort())
  })

  it('issues nothing without a connected account, or once it is turned off', async () => {
    const ctx = await cafe({ target })
    expect((await sale(ctx)).body.fiscal).toBeNull()
    await ctx.api.put('/fiscal', { issuerId: 'X' })
    await ctx.api.del('/fiscal')
    expect((await sale(ctx)).body.fiscal).toBeNull()
  })

  it("refuses to complete a sale the adapter can't document, saying why", async () => {
    const ctx = await connected()
    const { api, store } = ctx
    const order = (
      await api.post('/orders', {
        storeId: store.id,
        lines: [{ name: 'Forbidden thing', unitPriceMinor: 100 }],
      })
    ).body
    await api.post(`/orders/${order.id}/payments`, {
      method: 'CASH',
      amountMinor: order.totalMinor,
    })
    const res = await api.post(`/orders/${order.id}/complete`, {})
    expect(res.status).toBe(422)
    expect(res.body.error).toMatchObject({
      code: 'fiscal_error',
      message: 'This item cannot be invoiced',
    })
    expect((await api.get(`/orders/${order.id}`)).body.status).toBe('OPEN')
  })
})

describe('rejections and fixes', () => {
  it('puts a rejected document in the review queue, and sends it again with the same number', async () => {
    const ctx = await connected()
    authority.mode = 'reject'
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const doc = (await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal
    expect(doc).toMatchObject({ status: 'REJECTED', lastError: 'Buyer tax id unknown' })
    const review = (await ctx.api.get('/review-items?status=OPEN')).body.data
    expect(review).toEqual([
      expect.objectContaining({
        kind: 'FISCAL',
        subjectType: 'fiscal_document',
        subjectId: doc.id,
      }),
    ])

    authority.mode = 'up'
    const resent = await ctx.api.post(`/fiscal-documents/${doc.id}/resend`, {})
    expect(resent.status).toBe(200)
    expect(resent.body).toMatchObject({
      status: 'ACCEPTED',
      number: doc.number,
      externalId: doc.externalId,
    })
    expect((await ctx.api.get('/review-items?status=OPEN')).body.data).toEqual([])
  })

  it('makes a business invoice with saved tax details, and reissues it as a consumer one', async () => {
    const ctx = await connected()
    const { api } = ctx
    expect((await api.post('/tax-profiles', { taxId: '123', legalName: 'Acme' })).status).toBe(400)
    const profile = (
      await api.post('/tax-profiles', {
        taxId: '0614-280390-112-1',
        legalName: 'Acme S.A.',
        registration: '12345-6',
      })
    ).body
    expect(profile).toMatchObject({ taxId: '06142803901121', registration: '123456' })
    expect(
      (await api.get('/tax-profiles?q=0614')).body.data.map((p: { id: string }) => p.id),
    ).toContain(profile.id)

    const done = await sale(ctx, { taxProfileId: profile.id })
    expect(done.body).toMatchObject({ taxProfileId: profile.id, fiscal: { kind: 'test:business' } })
    await processEvents(done.body.id)
    const original = (await api.get(`/orders/${done.body.id}`)).body.fiscal
    expect(original.status).toBe('ACCEPTED')

    const replaced = await api.post(`/fiscal-documents/${original.id}/reissue`, {
      taxProfileId: null,
    })
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({
      kind: 'test:invoice',
      status: 'ACCEPTED',
      relatedId: original.id,
    })
    expect((await api.get(`/fiscal-documents/${original.id}`)).body.status).toBe('VOIDED')
    expect(authority.invalidated).toContain(original.externalId)
    const order = (await api.get(`/orders/${done.body.id}`)).body
    expect(order).toMatchObject({ taxProfileId: null, fiscal: { id: replaced.body.id } })
    const events = (await api.get('/fiscal-documents?kind=test:invalidation')).body.data
    expect(events.some((e: { relatedId: string }) => e.relatedId === original.id)).toBe(true)
  })

  it('invalidates the document when the sale is refunded in full', async () => {
    const ctx = await connected()
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const payment = done.body.payments[0]
    await ctx.api.post(`/orders/${done.body.id}/refunds`, {
      paymentId: payment.id,
      amountMinor: payment.amountMinor,
      reason: 'Wrong order',
    })
    await processEvents(done.body.id)
    const docs = (await ctx.api.get(`/fiscal-documents?orderId=${done.body.id}`)).body.data
    expect(docs[0]).toMatchObject({ status: 'VOIDED' })
    expect((await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal).toBeNull()
  })
})

describe('contingency', () => {
  it('issues offline when the authority is down, then reports and sends the documents', async () => {
    const ctx = await connected()
    authority.mode = 'down'
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const doc = (await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal
    expect(doc).toMatchObject({ status: 'CONTINGENCY', lastError: 'timeout' })
    const detail = (await ctx.api.get(`/fiscal-documents/${doc.id}`)).body
    expect(detail.document).toMatchObject({ deferred: true })

    await sweepFiscal(db, services) // still down: nothing reported
    expect((await ctx.api.get(`/fiscal-documents/${doc.id}`)).body.status).toBe('CONTINGENCY')

    authority.mode = 'up'
    await sweepFiscal(db, services) // reports, sends the batch, collects the results
    await sweepFiscal(db, services)
    const after = (await ctx.api.get(`/fiscal-documents/${doc.id}`)).body
    expect(after).toMatchObject({ status: 'ACCEPTED', stamp: expect.stringMatching(/^STAMP-/) })
    const reports = (await ctx.api.get('/fiscal-documents?kind=test:contingency')).body.data
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ status: 'ACCEPTED' })
  })
})

describe('access and exports', () => {
  it("keeps documents to their business, and exports a month's accepted ones", async () => {
    const ctx = await connected()
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const doc = (await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal

    const other = await connected()
    expect((await other.api.get(`/fiscal-documents/${doc.id}`)).status).toBe(404)
    expect((await other.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})).status).toBe(404)

    const month = new Date().toISOString().slice(0, 7)
    const csv = await ctx.api.raw(`/fiscal/exports/sales?month=${month}`)
    expect(csv.split('\n')).toEqual(['number', doc.number])
    expect((await ctx.api.get('/fiscal/exports/nope?month=2026-01')).status).toBe(404)
    void uuidv7
  })
})

describe('manual transmission and the test stage', () => {
  it('signs documents and waits; downloads them; records the answers; resumes when switched back', async () => {
    const ctx = await connected()
    await ctx.api.put('/fiscal', { issuerId: 'ISSUER-1', transmission: 'manual' })
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const doc = (await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal
    expect(doc.status).toBe('MANUAL')
    expect(authority.received).not.toContain(doc.externalId)
    expect((await ctx.api.get('/fiscal')).body).toMatchObject({
      transmission: 'manual',
      manualCount: 1,
    })

    const one = await ctx.api.raw(`/fiscal-documents/${doc.id}/download?file=request.json`)
    expect(JSON.parse(one)).toEqual({ documento: `signed:${doc.externalId}` })
    const zipped = await ctx.api.raw(`/fiscal-documents/${doc.id}/download`)
    expect(zipped.slice(0, 2)).toBe('PK')
    const bundle = await ctx.api.raw('/fiscal-documents/download')
    expect(bundle).toContain('request.json')
    expect(bundle).toContain(`${doc.number.replace(':', '_')}/document.json`)

    // Rejected by hand: to the review queue. Then accepted, from the authority's answer.
    const rejected = await ctx.api.post(`/fiscal-documents/${doc.id}/result`, {
      response: { estado: 'NO', mensaje: 'Bad NIT' },
    })
    expect(rejected.body).toMatchObject({ status: 'REJECTED', lastError: 'Bad NIT' })
    expect((await ctx.api.get('/review-items?status=OPEN')).body.data).toHaveLength(1)
    expect(
      (await ctx.api.post(`/fiscal-documents/${doc.id}/result`, { response: { x: 1 } })).status,
    ).toBe(400)
    const accepted = await ctx.api.post(`/fiscal-documents/${doc.id}/result`, {
      stamp: 'SELLO-123',
    })
    expect(accepted.body).toMatchObject({ status: 'ACCEPTED', stamp: 'SELLO-123' })
    expect((await ctx.api.get('/review-items?status=OPEN')).body.data).toEqual([])

    // A full refund in manual mode: the invalidation waits too, and the sale stays valid until it's recorded.
    const payment = done.body.payments[0]
    await ctx.api.post(`/orders/${done.body.id}/refunds`, {
      paymentId: payment.id,
      amountMinor: payment.amountMinor,
      reason: 'x',
    })
    await processEvents(done.body.id)
    const event = (await ctx.api.get('/fiscal-documents?kind=test:invalidation')).body.data[0]
    expect(event).toMatchObject({ status: 'MANUAL', relatedId: doc.id })
    expect((await ctx.api.get(`/fiscal-documents/${doc.id}`)).body.status).toBe('ACCEPTED')
    await ctx.api.post(`/fiscal-documents/${event.id}/result`, { stamp: 'SELLO-VOID' })
    expect((await ctx.api.get(`/fiscal-documents/${doc.id}`)).body.status).toBe('VOIDED')

    // Progress towards the test stage counts what was accepted, by hand or not.
    expect((await ctx.api.get('/fiscal')).body.testProgress).toEqual([
      { kind: 'test:invoice', label: 'Invoices', required: 3, accepted: 1 },
      { kind: 'test:invalidation', label: 'Invalidations', required: 1, accepted: 1 },
    ])

    // Switching back to automatic sends whatever is still waiting.
    const waiting = await sale(ctx)
    await processEvents(waiting.body.id)
    expect((await ctx.api.get(`/orders/${waiting.body.id}`)).body.fiscal.status).toBe('MANUAL')
    await ctx.api.put('/fiscal', { issuerId: 'ISSUER-1', transmission: 'automatic' })
    await ctx.api.post('/fiscal/sweep')
    expect((await ctx.api.get(`/orders/${waiting.body.id}`)).body.fiscal.status).toBe('ACCEPTED')
  })

  it('simulates an outage in the test environment, then reports and sends what was issued', async () => {
    const ctx = await connected()
    const outage = await ctx.api.post('/fiscal/outage', { minutes: 30 })
    expect(outage.body.outageUntil).not.toBeNull()
    const done = await sale(ctx)
    await processEvents(done.body.id)
    const doc = (await ctx.api.get(`/orders/${done.body.id}`)).body.fiscal
    expect(doc.status).toBe('CONTINGENCY')
    await ctx.api.post('/fiscal/sweep') // still down: nothing reported
    expect((await ctx.api.get(`/fiscal-documents/${doc.id}`)).body.status).toBe('CONTINGENCY')

    await ctx.api.post('/fiscal/outage', { minutes: 0 })
    await ctx.api.post('/fiscal/sweep')
    await ctx.api.post('/fiscal/sweep')
    expect((await ctx.api.get(`/fiscal-documents/${doc.id}`)).body.status).toBe('ACCEPTED')

    await ctx.api.put('/fiscal', { issuerId: 'ISSUER-1', production: true })
    expect((await ctx.api.post('/fiscal/outage', { minutes: 5 })).status).toBe(409)
    expect((await ctx.api.get('/fiscal')).body.testProgress).toEqual([])
  })
})
