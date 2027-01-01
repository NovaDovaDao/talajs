import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import type { Prisma, TalaDb } from '@talajs/db'
import pg from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authorityFor, type StoredRow } from '../src/domain/fiscal-environment.js'
import { HttpError } from '../src/errors.js'
import {
  createTalaConsumer,
  type EmailMessage,
  type FiscalAccountContext,
  type FiscalAdapter,
  type QueueMessage,
  type StoredDocument,
  sweepFiscal,
  type Transmission,
} from '../src/index.js'
import { cafe } from './fixtures.js'
import { call, createTestApp, testDb } from './helpers.js'

/**
 * Test and production tax documents stay apart (openspec: tax-environments). Titles start with the
 * scenario's identifier. The authority is in memory: nothing leaves the test.
 */

const KEY = btoa('k'.repeat(32))
const db = testDb(env)
const MONTH = new Date().toISOString().slice(0, 7)

// ── a tax authority in memory ───────────────────────────────────────────────

/** A call held open: the test knows when it arrived, and says when it may go on. */
function gate() {
  let arrived = () => {}
  let open = () => {}
  const reached = new Promise<void>((resolve) => {
    arrived = resolve
  })
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { reached, open, arrived, opened }
}
type Gate = ReturnType<typeof gate>

type Answer = 'accept' | 'reject' | 'silent' | 'throw'
type Held = 'issue' | 'transmit' | 'invalidate' | 'report' | 'results'

const authority = {
  answer: 'accept' as Answer,
  /** Every call with stored documents: their environments, and the account's. */
  calls: [] as {
    call: string
    account: boolean
    documents: { id: string; production: boolean }[]
  }[],
  /** What each invalidation said. */
  invalidations: [] as { id: string; reason: string; replacement: string | null }[],
  batches: new Map<string, { id: string; production: boolean }[]>(),
  held: {} as Partial<Record<Held, Gate>>,
  /** Signs in during `transmit`, after the gate. */
  signIn: false,
}

const environmentOf = (doc: StoredDocument) => (doc.document as { production: boolean }).production

function seen(name: string, account: FiscalAccountContext, ...docs: StoredDocument[]) {
  authority.calls.push({
    call: name,
    account: account.production,
    documents: docs.map((d) => ({ id: d.externalId, production: environmentOf(d) })),
  })
}

async function hold(name: Held) {
  const g = authority.held[name]
  if (!g) return
  delete authority.held[name]
  g.arrived()
  await g.opened
}

function answer(): Transmission {
  switch (authority.answer) {
    case 'accept':
      return { status: 'ACCEPTED', stamp: 'STAMP', signed: 'sig', response: {} }
    case 'reject':
      return { status: 'REJECTED', message: 'Buyer unknown', signed: 'sig', response: {} }
    case 'silent':
      return { status: 'UNREACHABLE', message: 'timeout', signed: null }
    default:
      throw new Error('Wrong password')
  }
}

const event = (kind: string, account: FiscalAccountContext) => ({
  kind,
  number: null,
  externalId: crypto.randomUUID(),
  document: { production: account.production },
  qrUrl: null,
})

const numbered = (docs: StoredDocument[]) => docs.map((d) => d.number ?? d.externalId).join('\n')

const adapter: FiscalAdapter = {
  id: 'env-tax',
  label: 'Test tax authority',
  kinds: { 'env:invoice': 'Invoice' },
  adjustmentKinds: { 'env:credit': 'Credit note' },
  adjustable: ['env:invoice'],
  forms: { account: [] },
  async setup(settings) {
    return {
      config: { issuerId: settings.issuerId },
      ...(settings.password ? { secrets: { password: String(settings.password) } } : {}),
      production: settings.production === true,
    }
  },
  async issue(_sale, account, ctx) {
    const number = ctx.identity?.number ?? `INV-${await ctx.sequence('invoice')}`
    await hold('issue')
    return {
      kind: 'env:invoice',
      number,
      externalId: ctx.identity?.externalId ?? crypto.randomUUID(),
      document: { production: account.production },
      qrUrl: null,
    }
  },
  async adjust(original, request, _sale, account, ctx) {
    seen('adjust', account, original)
    return {
      kind: 'env:credit',
      number: `NC-${await ctx.sequence('credit')}`,
      externalId: crypto.randomUUID(),
      document: { production: account.production, amount: request.amountMinor },
      qrUrl: null,
    }
  },
  async transmit(doc, account) {
    seen('transmit', account, doc)
    await hold('transmit')
    if (authority.signIn) {
      await account.session.set({ value: 'token', expiresAt: Date.now() + 3600_000 })
    }
    return answer()
  },
  async sign(doc, account) {
    seen('sign', account, doc)
    return `signed:${doc.externalId}`
  },
  async attachments(doc, account) {
    seen('attachments', account, doc)
    return [{ filename: 'invoice.json', contentType: 'application/json', content: '{}' }]
  },
  async invalidate(doc, request, account) {
    seen('invalidate', account, doc, ...(request.replacement ? [request.replacement] : []))
    authority.invalidations.push({
      id: doc.externalId,
      reason: request.reason,
      replacement: request.replacement?.externalId ?? null,
    })
    const voided = event('env:invalidation', account)
    await hold('invalidate')
    return request.send === false
      ? { event: voided, transmission: { status: 'NOT_SENT', signed: 'sig' } }
      : { event: voided, transmission: answer() }
  },
  contingency: {
    async defer(doc, account) {
      seen('defer', account, doc)
      return { document: { ...(doc.document as object), deferred: true } }
    },
    async report(docs, _period, account) {
      seen('report', account, ...docs)
      await hold('report')
      return { event: event('env:contingency', account), transmission: answer() }
    },
    async send(docs, account) {
      seen('send', account, ...docs)
      const batch = crypto.randomUUID()
      authority.batches.set(
        batch,
        docs.map((d) => ({ id: d.externalId, production: environmentOf(d) })),
      )
      return { batch, signed: Object.fromEntries(docs.map((d) => [d.id, 'sig'])) }
    },
    async results(batch, account) {
      const documents = authority.batches.get(batch) ?? []
      authority.calls.push({ call: 'results', account: account.production, documents })
      await hold('results')
      const t = answer()
      return Object.fromEntries(documents.map((d) => [d.id, t]))
    },
  },
  receipt: (doc) => ({ lines: [{ label: 'Number', value: doc.number ?? '' }], qrUrl: null }),
  exports: {
    sales: {
      label: 'Sales',
      run(docs, month, account) {
        seen('run', account, ...docs)
        return {
          filename: `sales-${month}.csv`,
          contentType: 'text/csv',
          body: numbered(docs.filter((d) => d.kind === 'env:invoice' && d.status === 'ACCEPTED')),
        }
      },
    },
    everything: {
      label: 'Everything',
      run(docs, month, account) {
        seen('run', account, ...docs)
        return {
          filename: `all-${month}.csv`,
          contentType: 'text/csv',
          body: docs.map((d) => d.externalId).join('\n'),
        }
      },
    },
  },
}

/**
 * The database, with a gate where a reissue reads its accepted replacement: after the first step
 * (the replacement is accepted), before the second (the original is invalidated).
 */
const between: { steps: Gate | null } = { steps: null }
function gatedDb(e: Cloudflare.Env): TalaDb {
  const real = testDb(e)
  const forTenant: TalaDb['forTenant'] = (id) => {
    const tenant = real.forTenant(id)
    const documents = new Proxy(tenant.fiscalDocument, {
      get(target, name) {
        const value = Reflect.get(target, name)
        if (name !== 'findUniqueOrThrow') return value
        return async (args: never) => {
          const g = between.steps
          between.steps = null
          g?.arrived()
          await g?.opened
          return value.call(target, args)
        }
      },
    })
    return new Proxy(tenant, {
      get: (target, name) =>
        name === 'fiscalDocument' ? documents : Reflect.get(target, name, target),
    })
  }
  return new Proxy(real, {
    get: (target, name) => (name === 'forTenant' ? forTenant : Reflect.get(target, name, target)),
  })
}

const target = createTestApp({ db: gatedDb, fiscal: adapter, encryptionKey: KEY })
const services = { fiscal: adapter, encryptionKey: KEY }
const sent: EmailMessage[] = []
const consumer = createTalaConsumer<Cloudflare.Env>({
  db: testDb,
  fiscal: adapter,
  encryptionKey: KEY,
  receipts: {
    mailer: {
      send: async (m) => {
        sent.push(m)
        return { id: 'x' }
      },
    },
  },
})

beforeEach(() => {
  authority.answer = 'accept'
  authority.calls = []
  authority.invalidations = []
  authority.held = {}
  authority.signIn = false
  between.steps = null
  sent.length = 0
})

/** Whatever a test does: no document reaches the other environment. */
afterEach(() => {
  const mixed = authority.calls.filter((c) => c.documents.some((d) => d.production !== c.account))
  expect(mixed).toEqual([])
})

const callsFor = (externalId: string) =>
  authority.calls.filter((c) => c.documents.some((d) => d.id === externalId)).map((c) => c.call)

// ── a business ──────────────────────────────────────────────────────────────

type Cafe = Awaited<ReturnType<typeof cafe>>

const put = (ctx: Cafe, settings: Record<string, unknown> = {}) =>
  ctx.api.put('/fiscal', { issuerId: 'ISSUER-1', ...settings })

async function connected(settings: Record<string, unknown> = {}) {
  const ctx = await cafe({ target, pricesIncludeTax: true })
  expect((await put(ctx, settings)).status).toBe(200)
  return ctx
}

/** The account as a release before this one left it: changed, without closing anything. */
const forceProduction = (ctx: Cafe, production: boolean) =>
  db.client.fiscalAccount.update({ where: { tenantId: ctx.t.tenantId }, data: { production } })

const account = (ctx: Cafe) =>
  db.client.fiscalAccount.findUniqueOrThrow({ where: { tenantId: ctx.t.tenantId } })

/** A completed sale; untracked lines, so stock doesn't limit how many. */
async function sell(ctx: Cafe, customerId?: string) {
  const order = (
    await ctx.api.post('/orders', {
      storeId: ctx.store.id,
      lines: [{ name: 'Gift card', unitPriceMinor: 500 }],
      ...(customerId ? { customerId } : {}),
    })
  ).body
  await ctx.api.post(`/orders/${order.id}/payments`, {
    method: 'CASH',
    amountMinor: order.totalMinor,
  })
  const done = await ctx.api.post(`/orders/${order.id}/complete`, {})
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  return done.body
}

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

/** A sale whose document the authority has answered. */
async function sold(ctx: Cafe) {
  const order = await sell(ctx)
  await processEvents(order.id)
  return order
}

const refund = async (ctx: Cafe, order: any, amountMinor: number) => {
  const res = await ctx.api.post(`/orders/${order.id}/refunds`, {
    paymentId: order.payments[0].id,
    amountMinor,
    reason: 'Wrong order',
  })
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
  await processEvents(order.id)
}

const row = (id: string) => db.client.fiscalDocument.findUniqueOrThrow({ where: { id } })
const change = (id: string, data: Prisma.FiscalDocumentUncheckedUpdateInput) =>
  db.client.fiscalDocument.update({ where: { id }, data })
const status = async (id: string) => (await row(id)).status

/** A document as an older release could have left it: on its own order, in any state. */
async function straggler(
  ctx: Cafe,
  production: boolean,
  data: Prisma.FiscalDocumentUncheckedUpdateInput,
) {
  const order = await sell(ctx)
  const id: string = order.fiscal.id
  await change(id, { production, document: { production }, ...data })
  return row(id)
}

const snapshot = async (ctx: Cafe) => {
  const where = { tenantId: ctx.t.tenantId }
  return {
    documents: await db.client.fiscalDocument.findMany({ where, orderBy: { id: 'asc' } }),
    sequences: await db.client.fiscalSequence.findMany({ where, orderBy: { key: 'asc' } }),
  }
}

const reviews = async (ctx: Cafe, open: 'OPEN' | 'RESOLVED' = 'OPEN') =>
  (await ctx.api.get(`/review-items?status=${open}`)).body.data as {
    subjectId: string
    details: { reason: string; message: string }
  }[]

const numberOf = (order: { fiscal: { number: string } }) =>
  Number(order.fiscal.number.split('-')[1])

/** Waits until `n` statements wait for the account's lock. Not a fixed wait: it asks Postgres. */
async function someoneWaitsForTheAccount(n = 1) {
  for (;;) {
    const [found] = await db.client.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query LIKE '%tala.fiscal_account%FOR UPDATE%'
        AND pid <> pg_backend_pid()`
    if (found && found.n >= BigInt(n)) return 'waiting' as const
  }
}

// ── scenarios ───────────────────────────────────────────────────────────────

describe('each document has one environment', () => {
  it('A1 takes the environment from the account, and shows it on the document', async () => {
    const ctx = await connected()
    const first = await sold(ctx)
    expect(first.fiscal.production).toBe(false)
    expect((await put(ctx, { production: true })).body.production).toBe(true)
    const second = await sold(ctx)
    expect(second.fiscal.production).toBe(true)
    const listed = (await ctx.api.get('/fiscal-documents')).body.data
    expect(listed.map((d: any) => [d.id, d.production])).toEqual([
      [second.fiscal.id, true],
      [first.fiscal.id, false],
    ])
    expect((await row(first.fiscal.id)).document).toEqual({ production: false })
    expect((await ctx.api.get(`/fiscal-documents/${first.fiscal.id}`)).body.production).toBe(false)
  })

  it('A1 an offline sale gets the environment of the account when it arrives', async () => {
    const ctx = await connected({ production: true })
    const created = await ctx.api.post('/terminals', {
      storeId: ctx.store.id,
      name: 'Front',
      code: 'T1',
    })
    const paired = await call(
      null,
      'POST',
      '/v1/terminal/pair',
      { pairingCode: created.body.pairingCode },
      target,
    )
    const orderId = uuidv7()
    const at = new Date().toISOString()
    const mutations = [
      ['order.open', { orderId, number: 'T1-0001' }],
      [
        'order.add_lines',
        {
          orderId,
          lines: [
            {
              id: uuidv7(),
              variantId: ctx.ids.croissant,
              itemName: 'Croissant',
              variantName: 'Regular',
              unitPriceMinor: 350,
              quantity: 1,
              taxRateBps: 825,
            },
          ],
        },
      ],
      ['order.pay', { orderId, paymentId: uuidv7(), method: 'CASH', amountMinor: 350 }],
      ['order.complete', { orderId }],
    ].map(([type, payload]) => ({ id: uuidv7(), clientTs: at, type, payload }))
    const pushed = await ctx.t.as({ bearer: paired.body.token }).post('/sync/push', { mutations })
    expect(pushed.body.results.map((r: any) => r.status)).toEqual(Array(4).fill('APPLIED'))
    const order = (await ctx.api.get(`/orders/${orderId}`)).body
    expect(order.fiscal).toMatchObject({ production: true, number: 'INV-1' })
  })
})

describe('an export contains one environment', () => {
  it('B3 exports the environment the account is in, and the other one after a change', async () => {
    const ctx = await connected()
    const test = await sold(ctx)
    const testVoided = await sold(ctx)
    await refund(ctx, testVoided, 500)
    await put(ctx, { production: true })
    const real = await sold(ctx)
    const realVoided = await sold(ctx)
    await refund(ctx, realVoided, 500)

    const books = async () => ({
      sales: (await ctx.api.raw(`/fiscal/exports/sales?month=${MONTH}`)).split('\n'),
      environments: new Set(
        await Promise.all(
          (await ctx.api.raw(`/fiscal/exports/everything?month=${MONTH}`))
            .split('\n')
            .map(async (externalId) => {
              const where = { tenantId_externalId: { tenantId: ctx.t.tenantId, externalId } }
              return (await db.client.fiscalDocument.findUniqueOrThrow({ where })).production
            }),
        ),
      ),
    })
    expect(await books()).toEqual({ sales: [real.fiscal.number], environments: new Set([true]) })
    expect((await put(ctx, { production: false })).status).toBe(200)
    expect(await books()).toEqual({ sales: [test.fiscal.number], environments: new Set([false]) })
  })
})

describe('a document goes only to its own environment', () => {
  it('C1 the queue leaves a straggler alone', async () => {
    const ctx = await connected()
    const customer = (await ctx.api.post('/customers', { name: 'Ada', email: 'ada@example.com' }))
      .body
    const order = await sell(ctx, customer.id)
    await forceProduction(ctx, true)
    const before = await row(order.fiscal.id)
    await processEvents(order.id)
    expect(authority.calls).toEqual([])
    expect(await row(order.fiscal.id)).toEqual(before)
    // The receipt is still emailed, without the document's files.
    expect(sent).toHaveLength(1)
    expect(sent[0]?.attachments ?? []).toEqual([])
  })

  it('C1 the receipt of a test document has no files once the account is in production', async () => {
    const ctx = await connected()
    const customer = (await ctx.api.post('/customers', { name: 'Ada', email: 'ada@example.com' }))
      .body
    const first = await sell(ctx, customer.id)
    await processEvents(first.id)
    expect(sent[0]?.attachments).toHaveLength(1)
    const second = await sell(ctx, customer.id)
    await change(second.fiscal.id, { status: 'ACCEPTED', stamp: 'S' })
    await forceProduction(ctx, true)
    await processEvents(second.id)
    expect(sent).toHaveLength(2)
    expect(sent[1]?.attachments ?? []).toEqual([])
  })

  it('C2 the sweep sends the test documents, and leaves production stragglers alone', async () => {
    const ctx = await connected()
    const reported = uuidv7()
    const batch = crypto.randomUUID()
    const stragglers = [
      await straggler(ctx, true, { status: 'PENDING' }),
      await straggler(ctx, true, { status: 'CONTINGENCY' }),
      await straggler(ctx, true, { status: 'CONTINGENCY', contingencyId: reported }),
      await straggler(ctx, true, { status: 'CONTINGENCY', contingencyId: reported, batch }),
      await straggler(ctx, true, { status: 'MANUAL', signed: 'sig' }),
    ]
    authority.batches.set(
      batch,
      stragglers.map((d) => ({ id: d.externalId, production: true })),
    )
    const pending = await sell(ctx)
    const contingency = await straggler(ctx, false, { status: 'CONTINGENCY' })

    await sweepFiscal(db, services)
    await sweepFiscal(db, services)
    expect(await status(pending.fiscal.id)).toBe('ACCEPTED')
    expect(await status(contingency.id)).toBe('ACCEPTED')
    // The same through "send what's due now".
    const more = await sell(ctx)
    expect((await ctx.api.post('/fiscal/sweep')).status).toBe(200)
    expect(await status(more.fiscal.id)).toBe('ACCEPTED')

    for (const before of stragglers) {
      expect(callsFor(before.externalId)).toEqual([])
      expect(await row(before.id)).toEqual(before)
    }
  })

  for (const production of [false, true]) {
    const which = production ? 'production document in test' : 'test document in production'
    it(`C3 refuses each change to a ${which}`, async () => {
      const ctx = await connected()
      const rejected = await straggler(ctx, production, { status: 'REJECTED' })
      const accepted = await straggler(ctx, production, { status: 'ACCEPTED', stamp: 'S' })
      const manual = await straggler(ctx, production, { status: 'MANUAL', signed: 'sig' })
      await forceProduction(ctx, !production)
      const before = await snapshot(ctx)
      const attempts: [string, unknown][] = [
        [`${rejected.id}/resend`, {}],
        [`${accepted.id}/reissue`, { taxProfileId: null }],
        [
          `${accepted.id}/adjust`,
          { direction: 'credit', amountMinor: 100, description: 'Returned' },
        ],
        [`${accepted.id}/invalidate`, {}],
        [`${manual.id}/result`, { stamp: 'STAMP' }],
        [`${rejected.id}/result`, { rejected: true, message: 'No' }],
      ]
      for (const [path, body] of attempts) {
        const res = await ctx.api.post(`/fiscal-documents/${path}`, body)
        expect([path, res.status, res.body.error?.code]).toEqual([path, 409, 'invalid_state'])
        expect(res.body.error.message).toBe(
          production
            ? 'This is a production document. Switch tax documents back to production to send or change it.'
            : "This is a test document. It can't be sent or changed now that tax documents are in production.",
        )
      }
      expect(await snapshot(ctx)).toEqual(before)
      expect(authority.calls).toEqual([])
    })
  }

  it('C4 the download of everything to send leaves a straggler out', async () => {
    const ctx = await connected({ transmission: 'manual' })
    const own = await sold(ctx)
    expect(await status(own.fiscal.id)).toBe('MANUAL')
    const other = await straggler(ctx, true, { status: 'MANUAL', number: 'OTHER-1', signed: 'x' })
    const zip = await ctx.api.raw('/fiscal-documents/download')
    expect(zip).toContain(own.fiscal.number)
    expect(zip).not.toContain('OTHER-1')
    expect((await ctx.api.get('/fiscal')).body.manualCount).toBe(1)
    // One document by itself can still be read: it's the history.
    expect(await ctx.api.raw(`/fiscal-documents/${other.id}/download`)).toContain('OTHER-1')
  })

  it('C5 each call to the authority checks the documents first', async () => {
    const context = (production: boolean): FiscalAccountContext => ({
      tenantId: 't',
      production,
      config: {},
      secrets: async () => ({}),
      session: { get: async () => null, set: async () => {} },
    })
    const doc = (production: boolean): StoredRow => ({
      id: uuidv7(),
      kind: 'env:invoice',
      number: 'INV-1',
      externalId: crypto.randomUUID(),
      status: 'ACCEPTED',
      stamp: 'S',
      document: { production },
      signed: null,
      meta: {},
      production,
      issuedAt: new Date(),
      acceptedAt: null,
    })
    const period = { from: new Date(), to: new Date() }
    const issuing = { sequence: async () => 1, at: new Date() }
    const voiding = { reason: 'error' as const, note: null, at: new Date() }
    const credit = { direction: 'credit' as const, amountMinor: 1, description: 'x' }
    for (const production of [false, true]) {
      const own = doc(production)
      const other = doc(!production)
      const a = authorityFor(adapter, context(production))
      const attempts: Record<keyof typeof a, (d: StoredRow) => unknown> = {
        transmit: (d) => a.transmit(d),
        sign: (d) => a.sign(d),
        adjust: (d) => a.adjust(d, credit, {} as never, issuing),
        invalidate: (d) => a.invalidate(d, { ...voiding, replacement: null }),
        attachments: (d) => a.attachments(d),
        defer: (d) => a.defer(d),
        report: (d) => a.report([own, d], period),
        sendBatch: (d) => a.sendBatch([own, d]),
        batchResults: (d) => a.batchResults('batch', [own, d]),
        runExport: (d) => a.runExport('sales', [own, d], MONTH),
      }
      const everyAttempt = {
        ...attempts,
        replacement: (d: StoredRow) => a.invalidate(own, { ...voiding, replacement: d }),
      }
      for (const [name, attempt] of Object.entries(everyAttempt)) {
        authority.calls = []
        let error: unknown = null
        try {
          await attempt(other)
        } catch (e) {
          error = e
        }
        expect(error, name).toBeInstanceOf(HttpError)
        expect(error, name).toMatchObject({ status: 409, code: 'invalid_state' })
        expect(authority.calls, name).toEqual([])
        // And it does call the adapter for a document of its own.
        await attempt(own)
        expect(authority.calls, name).toHaveLength(1)
      }
    }
  })
})

/** One document in each waiting state and an accepted one, all in test. */
async function waitingTests(ctx: Cafe) {
  const accepted = await sold(ctx)
  const pending = await sell(ctx)
  const manual = await sell(ctx)
  await change(manual.fiscal.id, { status: 'MANUAL', signed: 'sig' })
  const contingency = await sell(ctx)
  await change(contingency.fiscal.id, {
    status: 'CONTINGENCY',
    contingencyId: uuidv7(),
    batch: 'B-1',
    attempts: 2,
    lastError: 'timeout',
  })
  return { accepted, waiting: [pending, manual, contingency] }
}

describe('the change to production closes waiting test documents', () => {
  it('D1 says how many wait before the change', async () => {
    const ctx = await connected()
    await waitingTests(ctx)
    const body = (await ctx.api.get('/fiscal')).body
    expect(body.waitingTestDocuments).toBe(3)
    expect(body).not.toHaveProperty('closedTestDocuments')
  })

  it('D2 closes them, keeps their content, and writes the number in the audit log', async () => {
    const ctx = await connected()
    const { accepted, waiting } = await waitingTests(ctx)
    const before = await Promise.all(waiting.map((o) => row(o.fiscal.id)))
    const changed = await put(ctx, { production: true })
    expect(changed.body).toMatchObject({
      production: true,
      closedTestDocuments: 3,
      waitingTestDocuments: 0,
    })
    for (const b of before) {
      const { updatedAt: _a, ...after } = await row(b.id)
      const { updatedAt: _b, ...old } = b
      expect(after).toEqual({ ...old, status: 'CLOSED', nextAttemptAt: null })
    }
    expect(await status(accepted.fiscal.id)).toBe('ACCEPTED')
    const entry = await db.client.auditLog.findFirstOrThrow({
      where: { tenantId: ctx.t.tenantId, action: 'fiscal_account.updated' },
      orderBy: { id: 'desc' },
    })
    expect(entry.details).toMatchObject({ production: true, closedTestDocuments: 3 })
    expect(entry.actor).not.toBe('system')
    // They stay in the list, and on their orders.
    const listed = (await ctx.api.get('/fiscal-documents?status=CLOSED')).body.data
    expect(listed.map((d: any) => d.id).sort()).toEqual(before.map((b) => b.id).sort())
    for (const o of waiting) {
      expect((await ctx.api.get(`/orders/${o.id}`)).body.fiscal).toMatchObject({
        id: o.fiscal.id,
        status: 'CLOSED',
        number: o.fiscal.number,
      })
    }
    // Nothing sends them afterwards.
    authority.calls = []
    for (const o of waiting) await processEvents(o.id)
    await sweepFiscal(db, services)
    for (const b of before) expect(callsFor(b.externalId)).toEqual([])
  })

  it('D3 a change to automatic sending in the same request does not reopen them', async () => {
    const ctx = await connected({ transmission: 'manual' })
    const order = await sold(ctx)
    expect(await status(order.fiscal.id)).toBe('MANUAL')
    const changed = await put(ctx, { production: true, transmission: 'automatic' })
    expect(changed.body).toMatchObject({ transmission: 'automatic', closedTestDocuments: 1 })
    expect(await status(order.fiscal.id)).toBe('CLOSED')
  })

  it("D3 automatic sending resumes only the documents of the account's environment", async () => {
    const ctx = await connected({ transmission: 'manual' })
    const own = await sold(ctx)
    const other = await straggler(ctx, true, { status: 'MANUAL', signed: 'sig' })
    await put(ctx, { transmission: 'automatic' })
    expect(await status(own.fiscal.id)).toBe('PENDING')
    expect(await row(other.id)).toEqual(other)
  })

  it('D4 resolves the review items of test documents', async () => {
    const ctx = await connected()
    authority.answer = 'reject'
    const order = await sold(ctx)
    expect((await reviews(ctx)).map((r) => r.subjectId)).toEqual([order.fiscal.id])
    await put(ctx, { production: true })
    expect(await status(order.fiscal.id)).toBe('REJECTED')
    expect(await reviews(ctx)).toEqual([])
    expect((await reviews(ctx, 'RESOLVED')).map((r) => r.subjectId)).toEqual([order.fiscal.id])
    // A production document's stays open when the settings are saved again.
    const real = await sold(ctx)
    await put(ctx, { production: true })
    expect((await reviews(ctx)).map((r) => r.subjectId)).toEqual([real.fiscal.id])
  })

  for (const how of ['the sweep', 'send what is due now'] as const) {
    it(`D5 ${how} closes what an earlier change left`, async () => {
      const ctx = await connected()
      const { waiting } = await waitingTests(ctx)
      await forceProduction(ctx, true)
      authority.calls = []
      if (how === 'the sweep') await sweepFiscal(db, services)
      else await ctx.api.post('/fiscal/sweep')
      for (const o of waiting) {
        expect(await status(o.fiscal.id)).toBe('CLOSED')
        expect(callsFor(o.fiscal.externalId)).toEqual([])
      }
    })
  }

  it('D5 businesses the sweep can do nothing for do not use up its limit', async () => {
    // 120 businesses in test that send by hand, each with a contingency that waits for a person.
    const ids = Array.from({ length: 120 }, () => ({
      tenant: uuidv7(),
      store: uuidv7(),
      doc: uuidv7(),
    }))
    const at = new Date()
    await db.client.tenant.createMany({
      data: ids.map((i) => ({ id: i.tenant, name: 'T', slug: i.tenant, defaultCurrency: 'USD' })),
    })
    await db.client.store.createMany({
      data: ids.map((i) => ({
        id: i.store,
        tenantId: i.tenant,
        name: 'Main',
        slug: 'main',
        currency: 'USD',
        timezone: 'UTC',
      })),
    })
    await db.client.fiscalAccount.createMany({
      data: ids.map((i) => ({
        id: uuidv7(),
        tenantId: i.tenant,
        adapter: adapter.id,
        transmission: 'manual',
      })),
    })
    await db.client.fiscalDocument.createMany({
      data: ids.map((i) => ({
        id: i.doc,
        tenantId: i.tenant,
        storeId: i.store,
        kind: 'env:invoice',
        externalId: i.doc,
        status: 'CONTINGENCY' as const,
        document: { production: false },
        production: false,
        issuedAt: at,
      })),
    })
    const ctx = await connected()
    const order = await sell(ctx)
    const left = await connected()
    const old = await sell(left)
    await forceProduction(left, true)
    await sweepFiscal(db, services)
    expect(await status(order.fiscal.id)).toBe('ACCEPTED')
    expect(await status(old.fiscal.id)).toBe('CLOSED')
  })
})

describe('work at the same time as the change', () => {
  it('E1 the change waits for an open sale, then closes its document', async () => {
    const ctx = await connected()
    const issuing = gate()
    authority.held.issue = issuing
    const sale = sell(ctx)
    await issuing.reached
    const changing = put(ctx, { production: true })
    await Promise.race([changing, someoneWaitsForTheAccount()])
    issuing.open()
    const [order, changed] = await Promise.all([sale, changing])
    expect(changed.body).toMatchObject({ production: true, closedTestDocuments: 1 })
    expect(await row(order.fiscal.id)).toMatchObject({ production: false, status: 'CLOSED' })
  })

  const outcomes: [string, Answer][] = [
    ['accepted', 'accept'],
    ['rejected', 'reject'],
    ['no answer', 'silent'],
    ['refused credentials', 'throw'],
  ]
  for (const [name, outcome] of outcomes) {
    it(`E2 a document on its way stays closed: ${name}`, async () => {
      const ctx = await connected()
      const order = await sell(ctx)
      // The third failure in a row would also make a review item.
      await change(order.fiscal.id, { attempts: 2 })
      const sending = gate()
      authority.held.transmit = sending
      const processing = processEvents(order.id)
      await sending.reached
      expect((await put(ctx, { production: true })).body.closedTestDocuments).toBe(1)
      const closed = await row(order.fiscal.id)
      authority.answer = outcome
      sending.open()
      await processing
      expect(closed.status).toBe('CLOSED')
      expect(await row(order.fiscal.id)).toEqual(closed)
      expect(await reviews(ctx)).toEqual([])
    })
  }

  for (const step of ['report', 'results'] as const) {
    for (const outcome of ['accept', 'reject'] as const) {
      it(`E2 a contingency document stays closed: ${step}, ${outcome}`, async () => {
        const ctx = await connected()
        const doc = await straggler(ctx, false, { status: 'CONTINGENCY' })
        const working = gate()
        authority.held[step] = working
        const sweeping = ctx.api.post('/fiscal/sweep')
        await working.reached
        expect((await put(ctx, { production: true })).body.closedTestDocuments).toBe(1)
        const closed = await row(doc.id)
        authority.answer = outcome
        working.open()
        await sweeping
        expect(closed.status).toBe('CLOSED')
        expect(await row(doc.id)).toEqual(closed)
        expect(await reviews(ctx)).toEqual([])
      })
    }
  }

  it('E3 two changes at once close each document once', async () => {
    const ctx = await connected()
    await waitingTests(ctx)
    const both = await Promise.all([put(ctx, { production: true }), put(ctx, { production: true })])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(both.reduce((n, r) => n + r.body.closedTestDocuments, 0)).toBe(3)
  })

  it('E4 a test sign-in that ends after the change is not stored', async () => {
    const ctx = await connected()
    authority.signIn = true
    await sold(ctx)
    expect((await account(ctx)).session).not.toBeNull()
    const order = await sell(ctx)
    const sending = gate()
    authority.held.transmit = sending
    const processing = processEvents(order.id)
    await sending.reached
    await put(ctx, { production: true })
    sending.open()
    await processing
    expect(await account(ctx)).toMatchObject({
      production: true,
      session: null,
      sessionExpiresAt: null,
    })
  })
})

describe('a change back to test', () => {
  for (const waits of ['PENDING', 'MANUAL', 'CONTINGENCY'] as const) {
    it(`F1 is refused while a production document waits (${waits})`, async () => {
      const ctx = await connected({ production: true, password: 'pw' })
      const order = await sell(ctx)
      await change(order.fiscal.id, { status: waits })
      const before = { account: await account(ctx), ...(await snapshot(ctx)) }
      const res = await put(ctx, {
        issuerId: 'ISSUER-2',
        password: 'other',
        production: false,
        transmission: 'manual',
      })
      expect([res.status, res.body.error.code]).toEqual([409, 'invalid_state'])
      expect(res.body.error.message).toMatch(/^1 production document still waits to be sent\./)
      expect({ account: await account(ctx), ...(await snapshot(ctx)) }).toEqual(before)
    })
  }

  it('F1 says how many wait', async () => {
    const ctx = await connected({ production: true })
    for (let i = 0; i < 3; i++) await sell(ctx)
    expect((await put(ctx, { production: false })).body.error.message).toBe(
      '3 production documents still wait to be sent. Send them or record their results, then switch to test.',
    )
  })

  it('F2 is possible when none waits, and closed documents stay closed', async () => {
    const ctx = await connected()
    const closed = await sell(ctx)
    await put(ctx, { production: true })
    await sold(ctx)
    authority.answer = 'reject'
    await sold(ctx) // A rejected one doesn't block the change.
    const back = await put(ctx, { production: false })
    expect(back.status).toBe(200)
    expect(back.body).toMatchObject({ production: false, waitingTestDocuments: 0 })
    await sweepFiscal(db, services)
    expect(await status(closed.fiscal.id)).toBe('CLOSED')
    const result = await ctx.api.post(`/fiscal-documents/${closed.fiscal.id}/result`, {
      stamp: 'S',
    })
    expect(result.status).toBe(409)
    expect(await status(closed.fiscal.id)).toBe('CLOSED')
  })

  it('F3 does not happen when the request says nothing about it', async () => {
    const ctx = await connected({ production: true })
    const changed = await put(ctx, { transmission: 'manual' })
    expect(changed.body).toMatchObject({ production: true, transmission: 'manual' })
    expect((await account(ctx)).production).toBe(true)
    // Only true or false changes it.
    expect((await put(ctx, { production: 'no' })).status).toBe(400)
    expect((await account(ctx)).production).toBe(true)
  })

  it('F4 a refund of a production sale goes to the review queue', async () => {
    const ctx = await connected({ production: true })
    const full = await sold(ctx)
    const partial = await sold(ctx)
    await put(ctx, { production: false })
    const before = await Promise.all([full, partial].map((o) => row(o.fiscal.id)))
    const count = (await snapshot(ctx)).documents.length
    authority.calls = []
    await refund(ctx, full, 500)
    await refund(ctx, partial, 200)
    expect(authority.calls).toEqual([])
    expect(await Promise.all([full, partial].map((o) => row(o.fiscal.id)))).toEqual(before)
    expect((await snapshot(ctx)).documents).toHaveLength(count)
    const open = await reviews(ctx)
    expect(open.map((r) => r.subjectId).sort()).toEqual([full.fiscal.id, partial.fiscal.id].sort())
    for (const item of open) {
      expect(item.details.reason).toBe('other_environment')
      expect(item.details.message).toMatch(/Switch them back to production/)
    }
    // A second refund of the same sale doesn't add another.
    await refund(ctx, partial, 300)
    expect(await reviews(ctx)).toHaveLength(2)
  })

  it('F4 the item is made even when the document has another open one', async () => {
    const ctx = await connected({ production: true })
    const order = await sold(ctx)
    await db.client.reviewItem.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.t.tenantId,
        kind: 'FISCAL',
        subjectType: 'fiscal_document',
        subjectId: order.fiscal.id,
        details: { reason: 'partial_refund', message: 'x' },
      },
    })
    await put(ctx, { production: false })
    await refund(ctx, order, 500)
    expect((await reviews(ctx)).map((r) => r.details.reason).sort()).toEqual([
      'other_environment',
      'partial_refund',
    ])
  })

  it('F5 a refund of a test sale in production needs nothing', async () => {
    const ctx = await connected()
    const full = await sold(ctx)
    const partial = await sold(ctx)
    await put(ctx, { production: true })
    const before = await snapshot(ctx)
    authority.calls = []
    await refund(ctx, full, 500)
    await refund(ctx, partial, 200)
    expect(authority.calls).toEqual([])
    expect(await snapshot(ctx)).toEqual(before)
    expect(await reviews(ctx)).toEqual([])
  })
})

describe('a replaced production document that is still valid', () => {
  const reissue = (ctx: Cafe, id: string) =>
    ctx.api.post(`/fiscal-documents/${id}/reissue`, { taxProfileId: null })
  const sales = async (ctx: Cafe) =>
    (await ctx.api.raw(`/fiscal/exports/sales?month=${MONTH}`)).split('\n').filter(Boolean)
  const replacementOf = (id: string) =>
    db.client.fiscalDocument.findFirstOrThrow({
      where: { relatedId: id, kind: 'env:invoice' },
      orderBy: { id: 'desc' },
    })

  /** One open item, which says what happened and what to do, and the same text in the answer. */
  async function expectItem(ctx: Cafe, originalId: string, answerText?: string) {
    const original = await row(originalId)
    const replacement = await replacementOf(originalId)
    expect([original.status, replacement.status]).toEqual(['ACCEPTED', 'ACCEPTED'])
    const open = await reviews(ctx)
    expect(open.map((r) => [r.subjectId, r.details.reason])).toEqual([
      [originalId, 'original_still_valid'],
    ])
    expect(open[0]?.details).toMatchObject({
      orderId: original.orderId,
      documentId: originalId,
      replacementId: replacement.id,
    })
    const text = open[0]?.details.message ?? ''
    expect(text).toContain(`${replacement.number} replaced ${original.number} and was accepted`)
    expect(text).toContain(`Tala has no confirmation that ${original.number} was invalidated`)
    expect(text).toContain(`First look up ${original.number} at the tax authority`)
    expect(text).toContain(`If ${original.number} is valid, invalidate it from its order`)
    expect(text).toContain(`If ${original.number} is already invalidated, set Sending to by hand`)
    if (answerText !== undefined) expect(answerText).toContain(text)
  }

  /** The account changes to test after the replacement is accepted, before the next step. */
  async function changedBetweenSteps(ctx: Cafe, sending: 'automatic' | 'manual') {
    const order = await sold(ctx)
    const id: string = order.fiscal.id
    let second: () => Promise<any> = () => reissue(ctx, id)
    if (sending === 'manual') {
      await put(ctx, { transmission: 'manual' })
      const waits = await reissue(ctx, id)
      expect(waits.body.status).toBe('MANUAL')
      second = () => ctx.api.post(`/fiscal-documents/${waits.body.id}/result`, { stamp: 'BY HAND' })
    }
    const g = gate()
    between.steps = g
    const working = second()
    await g.reached
    const changed = await put(ctx, { production: false })
    g.open()
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    return { id, answer: await working }
  }

  for (const sending of ['automatic', 'manual'] as const) {
    it(`F6 the account changes between the two steps of a reissue (${sending})`, async () => {
      const ctx = await connected({ production: true })
      const { id, answer } = await changedBetweenSteps(ctx, sending)
      expect([answer.status, answer.body.error?.code]).toEqual([409, 'invalid_state'])
      await expectItem(ctx, id, answer.body.error.message)
      expect(authority.calls.filter((c) => c.call === 'invalidate')).toEqual([])

      // A second try and a sweep change nothing, take no number, and add no item.
      const before = await snapshot(ctx)
      expect((await reissue(ctx, id)).status).toBe(409)
      expect((await ctx.api.post(`/fiscal-documents/${id}/invalidate`, {})).status).toBe(409)
      await sweepFiscal(db, services)
      await ctx.api.post('/fiscal/sweep')
      expect(await snapshot(ctx)).toEqual(before)
      await expectItem(ctx, id)
    })
  }

  const answers: [string, Answer, number][] = [
    ['refused', 'reject', 422],
    ['not answered', 'silent', 503],
  ]
  for (const [name, outcome, code] of answers) {
    it(`F7 the account changes during an invalidation that is then ${name}`, async () => {
      const ctx = await connected({ production: true })
      const order = await sold(ctx)
      const g = gate()
      authority.held.invalidate = g
      const working = reissue(ctx, order.fiscal.id)
      await g.reached
      expect((await put(ctx, { production: false })).status).toBe(200)
      authority.answer = outcome
      g.open()
      const answer = await working
      expect(answer.status).toBe(code)
      expect(answer.body.error.message).toContain(
        outcome === 'reject' ? 'Buyer unknown' : 'timeout',
      )
      await expectItem(ctx, order.fiscal.id, answer.body.error.message)
    })
  }

  it('F7 the account changes during an invalidation that is then accepted', async () => {
    const ctx = await connected({ production: true })
    const order = await sold(ctx)
    const g = gate()
    authority.held.invalidate = g
    const working = reissue(ctx, order.fiscal.id)
    await g.reached
    expect((await put(ctx, { production: false })).status).toBe(200)
    await expectItem(ctx, order.fiscal.id)
    g.open()
    expect((await working).status).toBe(200)
    expect(await status(order.fiscal.id)).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('F7 the account changes while an invalidation to send by hand is signed', async () => {
    const ctx = await connected({ production: true })
    const order = await sold(ctx)
    await put(ctx, { transmission: 'manual' })
    const waits = await reissue(ctx, order.fiscal.id)
    const g = gate()
    authority.held.invalidate = g
    const working = ctx.api.post(`/fiscal-documents/${waits.body.id}/result`, { stamp: 'S' })
    await g.reached
    expect((await put(ctx, { production: false })).status).toBe(200)
    g.open()
    const answer = await working
    expect(answer.status).toBe(409)
    await expectItem(ctx, order.fiscal.id, answer.body.error.message)
  })

  it('F7 a replacement accepted after a contingency: the change finds the original', async () => {
    const ctx = await connected({ production: true })
    const order = await sold(ctx)
    authority.answer = 'silent'
    expect((await reissue(ctx, order.fiscal.id)).body.status).toBe('CONTINGENCY')
    expect((await put(ctx, { production: false })).status).toBe(409)
    authority.answer = 'accept'
    await sweepFiscal(db, services)
    await put(ctx, { production: false })
    await expectItem(ctx, order.fiscal.id)
  })

  for (const sending of ['automatic', 'manual'] as const) {
    it(`F8 the item closes when the original is invalidated in production (${sending})`, async () => {
      const ctx = await connected({ production: true })
      const { id } = await changedBetweenSteps(ctx, sending)
      // The changes themselves don't close it, and don't add another.
      await put(ctx, { production: true })
      await put(ctx, { production: false })
      await put(ctx, { production: true })
      await sweepFiscal(db, services)
      await expectItem(ctx, id)
      expect(await sales(ctx)).toHaveLength(2)

      expect((await ctx.api.post(`/fiscal-documents/${id}/invalidate`, {})).status).toBe(200)
      if (sending === 'manual') {
        // Only signed: it's open until the authority's answer is recorded.
        await expectItem(ctx, id)
        const event = await db.client.fiscalDocument.findFirstOrThrow({
          where: { relatedId: id, kind: 'env:invalidation' },
        })
        const recorded = await ctx.api.post(`/fiscal-documents/${event.id}/result`, { stamp: 'S' })
        expect(recorded.status).toBe(200)
      }
      expect(await status(id)).toBe('VOIDED')
      expect(await reviews(ctx)).toEqual([])
      const closed = await reviews(ctx, 'RESOLVED')
      expect(closed.map((r) => r.subjectId)).toEqual([id])
      expect(await sales(ctx)).toEqual([(await replacementOf(id)).number])
    })
  }

  it('F8 closes only its own item', async () => {
    const ctx = await connected({ production: true })
    const { id } = await changedBetweenSteps(ctx, 'automatic')
    await put(ctx, { production: true })
    await db.client.reviewItem.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.t.tenantId,
        kind: 'FISCAL',
        subjectType: 'fiscal_document',
        subjectId: id,
        details: { reason: 'partial_refund', message: 'x' },
      },
    })
    await ctx.api.post(`/fiscal-documents/${id}/invalidate`, {})
    expect((await reviews(ctx)).map((r) => r.details.reason)).toEqual(['partial_refund'])
  })

  it('F9 no item for a finished reissue, a credit note or a refused change', async () => {
    const ctx = await connected({ production: true })
    const replaced = await sold(ctx)
    expect((await reissue(ctx, replaced.fiscal.id)).status).toBe(200)
    await refund(ctx, await sold(ctx), 200)
    const unsent = await sell(ctx)
    expect((await put(ctx, { production: false })).status).toBe(409)
    await processEvents(unsent.id)
    expect((await put(ctx, { production: false })).status).toBe(200)
    expect(await reviews(ctx)).toEqual([])
  })

  /** A reissue whose second step gets no answer: both documents are valid. */
  async function unfinished(ctx: Cafe, id: string) {
    const g = gate()
    between.steps = g
    const working = reissue(ctx, id)
    await g.reached
    authority.answer = 'silent'
    g.open()
    expect((await working).status).toBe(503)
    authority.answer = 'accept'
    const replacement = await replacementOf(id)
    expect([await status(id), replacement.status]).toEqual(['ACCEPTED', 'ACCEPTED'])
    return replacement
  }

  /** What the authority gets when a person invalidates the document. */
  async function byHand(ctx: Cafe, id: string) {
    authority.invalidations = []
    const done = await ctx.api.post(`/fiscal-documents/${id}/invalidate`, {})
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(await status(id)).toBe('VOIDED')
    expect(authority.invalidations.map((i) => i.id)).toEqual([(await row(id)).externalId])
    return authority.invalidations.map(({ reason, replacement }) => [reason, replacement])[0]
  }

  /** The open items: the document, the replacement that each one names, and its text. */
  const items = async (ctx: Cafe) =>
    (await reviews(ctx)).map(({ subjectId, details }) => ({
      subjectId,
      replacementId: (details as { replacementId?: string }).replacementId,
      text: details.message,
    }))

  it('F12 the replacement was replaced too: the item names the newest valid one', async () => {
    const ctx = await connected({ production: true })
    const a = (await sold(ctx)).fiscal
    const b = await unfinished(ctx, a.id)
    expect((await reissue(ctx, b.id)).status).toBe(200)
    const c = await replacementOf(b.id)
    expect([await status(a.id), await status(b.id), c.status]).toEqual([
      'ACCEPTED',
      'VOIDED',
      'ACCEPTED',
    ])
    expect(await sales(ctx)).toHaveLength(2)
    expect((await put(ctx, { production: false })).status).toBe(200)
    const open = await items(ctx)
    expect(open).toMatchObject([{ subjectId: a.id, replacementId: c.id }])
    expect(open[0]?.text).toContain(`${c.number} replaced ${a.number} and was accepted`)

    // Back in production, the item leads to the end: the sale counts one time.
    await put(ctx, { production: true })
    expect((await ctx.api.post(`/fiscal-documents/${a.id}/invalidate`, {})).status).toBe(200)
    expect(await sales(ctx)).toEqual([c.number])
    expect(await reviews(ctx)).toEqual([])
  })

  it('F12 each valid original of a chain gets an item that names the newest valid one', async () => {
    const ctx = await connected({ production: true })
    const a = (await sold(ctx)).fiscal
    const b = await unfinished(ctx, a.id)
    const c = await unfinished(ctx, b.id)
    // The last one was replaced and invalidated later: it's the newest, but not valid.
    expect((await reissue(ctx, c.id)).status).toBe(200)
    const d = await replacementOf(c.id)
    expect((await ctx.api.post(`/fiscal-documents/${d.id}/invalidate`, {})).status).toBe(200)
    await put(ctx, { production: false })
    const open = await items(ctx)
    const named = new Map(open.map((i) => [i.subjectId, i.replacementId]))
    expect(open).toHaveLength(2)
    // After B, no replacement is valid: the newest is named, and the text doesn't count the sale.
    expect(named).toEqual(
      new Map([
        [a.id, b.id],
        [b.id, d.id],
      ]),
    )
    const text = open.find((i) => i.subjectId === b.id)?.text
    expect(text).toContain(`${d.number} was invalidated later`)
    expect(text).toContain(`If ${b.number} is valid and the sale was undone, invalidate it`)
    expect(text).not.toContain('counts more than once')
  })

  it('F12 a replacement that was never accepted makes no item', async () => {
    const ctx = await connected({ production: true })
    const rejected = (await sold(ctx)).fiscal
    authority.answer = 'reject'
    expect((await reissue(ctx, rejected.id)).body.status).toBe('REJECTED')
    authority.answer = 'accept'
    // Voided before it was accepted: it has no stamp.
    const voided = (await sold(ctx)).fiscal
    await change((await unfinished(ctx, voided.id)).id, { status: 'VOIDED', stamp: null })
    expect((await put(ctx, { production: false })).status).toBe(200)
    expect((await reviews(ctx)).map((r) => r.details.reason)).toEqual(['rejected'])
  })

  /** A business with `n` originals whose invalidation isn't confirmed: copies of a real one. */
  async function withOriginals(n: number) {
    const ctx = await connected({ production: true })
    const { fiscal } = await sold(ctx)
    const replacement = await unfinished(ctx, fiscal.id)
    const original = await row(fiscal.id)
    const copy = (doc: typeof original, id: string, relatedId: string | null) =>
      ({
        ...doc,
        id,
        relatedId,
        number: `COPY-${id}`,
        externalId: id,
      }) as Prisma.FiscalDocumentCreateManyInput
    const pairs = Array.from({ length: n - 1 }, () => [uuidv7(), uuidv7()] as const)
    await db.client.fiscalDocument.createMany({
      data: pairs.flatMap(([a, b]) => [copy(original, a, null), copy(replacement, b, a)]),
    })
    return { ctx, originals: [fiscal.id as string, ...pairs.map(([a]) => a)].sort() }
  }
  const openFor = async (ctx: Cafe) =>
    (
      await db.client.reviewItem.findMany({
        where: { tenantId: ctx.t.tenantId, status: 'OPEN' },
        select: { subjectId: true },
      })
    )
      .map((r) => r.subjectId)
      .sort()

  it('F13 the change uses as many statements for 50 originals as for 3', async () => {
    /** The statements that the driver sends while the account changes to test. */
    async function statements(ctx: Cafe) {
      const query = vi.spyOn(pg.Client.prototype, 'query')
      try {
        expect((await put(ctx, { production: false })).status).toBe(200)
        return query.mock.calls.length
      } finally {
        query.mockRestore()
      }
    }
    const counts: number[][] = []
    for (const n of [3, 50]) {
      const { ctx, originals } = await withOriginals(n)
      const first = await statements(ctx)
      expect(await openFor(ctx)).toEqual(originals)
      // The next change finds the items, and makes no second one.
      await put(ctx, { production: true })
      const next = await statements(ctx)
      expect(await openFor(ctx)).toEqual(originals)
      counts.push([first, next])
    }
    // Not zero: the driver is really watched.
    expect(counts[0]?.every((count) => count > 5)).toBe(true)
    expect(counts[1]).toEqual(counts[0])
  })

  it('F13 two changes at the same time make one item for each original', async () => {
    const { ctx, originals } = await withOriginals(5)
    const changes = await db.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tala.fiscal_account WHERE tenant_id = ${ctx.t.tenantId}::uuid FOR SHARE`
      const both = [put(ctx, { production: false }), put(ctx, { production: false })]
      await someoneWaitsForTheAccount(2)
      return both
    })
    expect((await Promise.all(changes)).map((r) => r.status)).toEqual([200, 200])
    expect(await openFor(ctx)).toEqual(originals)
  })

  for (const production of [true, false]) {
    const environment = production ? 'production' : 'test'

    it(`F10 by hand, a replaced document names its replacement (${environment})`, async () => {
      const ctx = await connected({ production })
      const { fiscal } = await sold(ctx)
      const replacement = await unfinished(ctx, fiscal.id)
      const [automatic] = authority.invalidations
      expect(await byHand(ctx, fiscal.id)).toEqual(['error', replacement.externalId])
      // The same as the second step of the reissue sent.
      expect(authority.invalidations).toEqual([automatic])
      expect(await status(replacement.id)).toBe('ACCEPTED')
    })

    it(`F11 a replacement in the other environment isn't named (${environment})`, async () => {
      const ctx = await connected({ production })
      const { fiscal } = await sold(ctx)
      const { id } = await unfinished(ctx, fiscal.id)
      await change(id, { production: !production, document: { production: !production } })
      expect(await byHand(ctx, fiscal.id)).toEqual(['rescinded', null])
    })
  }

  it('F10 with two accepted replacements, the newest is named', async () => {
    const ctx = await connected({ production: true })
    const { fiscal } = await sold(ctx)
    const first = await unfinished(ctx, fiscal.id)
    const second = await unfinished(ctx, fiscal.id)
    expect(second.id).not.toBe(first.id)
    expect(await byHand(ctx, fiscal.id)).toEqual(['error', second.externalId])
  })

  it('F11 without a replacement, the sale was rescinded; a credit note is none', async () => {
    const ctx = await connected({ production: true })
    expect(await byHand(ctx, (await sold(ctx)).fiscal.id)).toEqual(['rescinded', null])
    const credited = await sold(ctx)
    await refund(ctx, credited, 200)
    const note = await db.client.fiscalDocument.findFirstOrThrow({
      where: { relatedId: credited.fiscal.id },
    })
    expect([note.kind, note.status]).toEqual(['env:credit', 'ACCEPTED'])
    expect(await byHand(ctx, credited.fiscal.id)).toEqual(['rescinded', null])
  })

  for (const state of ['PENDING', 'MANUAL', 'CONTINGENCY', 'REJECTED', 'VOIDED'] as const) {
    it(`F11 a replacement that isn't accepted isn't named (${state})`, async () => {
      const ctx = await connected({ production: true })
      const { fiscal } = await sold(ctx)
      await change((await unfinished(ctx, fiscal.id)).id, { status: state })
      expect(await byHand(ctx, fiscal.id)).toEqual(['rescinded', null])
    })
  }
})

describe('each environment has its own numbers', () => {
  /** What a release before this one left: one counter for both environments. */
  const sharedCounter = (ctx: Cafe, last: bigint) =>
    db.client.fiscalSequence.create({ data: { tenantId: ctx.t.tenantId, key: 'invoice', last } })

  it('G1 a new business counts test and production apart', async () => {
    const ctx = await connected()
    const numbers = { test: [] as number[], production: [] as number[] }
    for (const [production, sales] of [
      [false, 3],
      [true, 1],
      [false, 1],
      [true, 1],
    ] as const) {
      expect((await put(ctx, { production })).status).toBe(200)
      for (let i = 0; i < sales; i++) {
        numbers[production ? 'production' : 'test'].push(numberOf(await sold(ctx)))
      }
    }
    expect(numbers).toEqual({ test: [1, 2, 3, 4], production: [1, 2] })
  })

  it('G2 a business that only tested: production starts at 1, test continues', async () => {
    const ctx = await connected()
    await sharedCounter(ctx, 7n)
    expect(numberOf(await sold(ctx))).toBe(8)
    await put(ctx, { production: true })
    expect(numberOf(await sold(ctx))).toBe(1)
    await put(ctx, { production: false })
    expect(numberOf(await sold(ctx))).toBe(9)
  })

  it('G2 the change moves the old counter when no test number was taken since', async () => {
    const ctx = await connected()
    await sharedCounter(ctx, 7n)
    await put(ctx, { production: true })
    expect(numberOf(await sold(ctx))).toBe(1)
    await put(ctx, { production: false })
    expect(numberOf(await sold(ctx))).toBe(8)
  })

  it('G3 a business already in production: its numbers continue and never repeat', async () => {
    const ctx = await connected({ production: true })
    await sharedCounter(ctx, 6n)
    expect(numberOf(await sold(ctx))).toBe(7)
    // As in the scenario: the shared counter is 7, and a production document exists.
    expect(numberOf(await sold(ctx))).toBe(8)
    await put(ctx, { production: false })
    expect(numberOf(await sold(ctx))).toBe(9)
    await put(ctx, { production: true })
    expect(numberOf(await sold(ctx))).toBe(9)
    await put(ctx, { production: false })
    expect(numberOf(await sold(ctx))).toBe(10)
  })

  it('G3 even a rejected production document keeps the counter', async () => {
    const ctx = await connected({ production: true })
    authority.answer = 'reject'
    expect(numberOf(await sold(ctx))).toBe(1)
    await put(ctx, { production: false })
    await put(ctx, { production: true })
    expect(numberOf(await sold(ctx))).toBe(2)
  })

  it('G4 sales at the same time get different numbers in each environment', async () => {
    const ctx = await connected()
    await sharedCounter(ctx, 7n)
    const six = async () =>
      (await Promise.all(Array.from({ length: 6 }, () => sell(ctx))))
        .map(numberOf)
        .sort((a, b) => a - b)
    expect(await six()).toEqual([8, 9, 10, 11, 12, 13])
    await put(ctx, { production: true })
    expect(await six()).toEqual([1, 2, 3, 4, 5, 6])
  })
})
