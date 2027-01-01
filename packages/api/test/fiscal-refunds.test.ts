import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import {
  createTalaConsumer,
  type FiscalAdapter,
  FiscalError,
  type IssuedDocument,
  type QueueMessage,
  type StoredDocument,
  sweepFiscal,
  type Transmission,
} from '../src/index.js'
import { cafe } from './fixtures.js'
import { createTestApp, testDb } from './helpers.js'

// What the tax authority is told after a refund: nothing is lost when the invoice isn't accepted
// yet, the authority is down or refuses, or two workers do the same work.

const KEY = btoa('k'.repeat(32))
const db = testDb(env)

const gate = () => {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/** A tax authority in memory. `payments` must add up to the sale, like a real one checks. */
const authority = {
  documents: 'up' as 'up' | 'down' | 'reject',
  invalidations: 'up' as 'up' | 'down' | 'reject' | 'throw',
  notes: true,
  invalidated: [] as { of: string; production: boolean }[],
  asked: 0,
  /** What each invalidation that reached it was about. */
  requests: [] as string[],
  /** What it says about a second invalidation of the same document. */
  repeated: 'this' as 'this' | 'unclear',
  /** What it says when it rejects. */
  says: 'Out of time',
  /** Refuses an invalidation that names a replacement which is invalidated. */
  checksReplacement: false,
  batches: new Map<string, string[]>(),
  /** Runs while a note is being issued, inside its transaction. */
  onAdjust: null as null | (() => Promise<void>),
  /** Runs while a document, or an invalidation, is on its way. */
  onTransmit: null as null | (() => Promise<void>),
  onInvalidate: null as null | ((of: string) => Promise<void>),
  /** Runs after it invalidated a document, before its answer arrives. */
  onInvalidated: null as null | (() => Promise<void>),
}

const answer = (mode: string, stamp: string): Transmission =>
  mode === 'down'
    ? { status: 'UNREACHABLE', message: 'timeout', signed: null }
    : mode === 'reject'
      ? {
          status: 'REJECTED',
          message: authority.says,
          signed: 'sig',
          response: { text: authority.says, list: Array(500).fill(authority.says) },
        }
      : { status: 'ACCEPTED', stamp, signed: 'sig', response: {} }

const event = (kind: string, document: unknown): IssuedDocument => ({
  kind,
  number: null,
  externalId: crypto.randomUUID(),
  document,
  qrUrl: null,
})

const adapter: FiscalAdapter = {
  id: 'test-refunds',
  label: 'Test tax authority',
  kinds: { 'test:invoice': 'Invoice' },
  adjustmentKinds: { 'test:note': 'Credit note' },
  adjustable: ['test:invoice'],
  forms: { account: [], taxProfile: [] },
  async setup(settings) {
    return { config: {}, production: settings.production === true }
  },
  async issue(sale, _account, ctx) {
    const paid = sale.payments.reduce((s, p) => s + p.amountMinor, 0)
    if (paid !== sale.totalMinor) {
      throw new FiscalError(`Payments (${paid}) don't add up to the total (${sale.totalMinor})`)
    }
    return {
      kind: 'test:invoice',
      number: ctx.identity?.number ?? `I-${await ctx.sequence('invoice')}`,
      externalId: ctx.identity?.externalId ?? crypto.randomUUID(),
      document: { total: sale.totalMinor, payments: sale.payments },
      qrUrl: null,
    }
  },
  async adjust(original, request, _sale, _account, ctx) {
    if (!authority.notes) throw new FiscalError('This document takes no notes')
    const number = `N-${await ctx.sequence('note')}`
    await authority.onAdjust?.()
    return {
      kind: 'test:note',
      number,
      externalId: crypto.randomUUID(),
      document: { of: original.externalId, amountMinor: request.amountMinor },
      qrUrl: null,
    }
  },
  receipt: () => ({ lines: [], qrUrl: null }),
  async transmit(doc) {
    await authority.onTransmit?.()
    return answer(authority.documents, `STAMP-${doc.externalId.slice(0, 8)}`)
  },
  async sign(doc) {
    return `signed:${doc.externalId}`
  },
  async invalidate(doc: StoredDocument, request, account) {
    const issued = event('test:invalidation', { of: doc.externalId })
    if (request.send === false) {
      return { event: issued, transmission: { status: 'NOT_SENT', signed: 'sig' } }
    }
    authority.asked++
    authority.requests.push(doc.externalId)
    await authority.onInvalidate?.(doc.externalId)
    if (authority.invalidations === 'throw') throw new Error('Wrong password')
    if (authority.invalidated.some((i) => i.of === doc.externalId)) {
      return {
        event: issued,
        transmission: {
          status: 'REJECTED',
          message: 'Already invalidated',
          signed: 'sig',
          response: {},
          alreadyInvalidated: authority.repeated,
        },
      }
    }
    const other = request.replacement?.externalId
    if (authority.checksReplacement && authority.invalidated.some((i) => i.of === other)) {
      return {
        event: issued,
        transmission: {
          status: 'REJECTED',
          message: 'The replacement is invalidated',
          signed: 'sig',
          response: {},
          alreadyInvalidated: 'unclear',
        },
      }
    }
    const transmission = answer(authority.invalidations, 'VOID')
    if (transmission.status === 'ACCEPTED') {
      authority.invalidated.push({ of: doc.externalId, production: account.production })
      await authority.onInvalidated?.()
    }
    return { event: issued, transmission }
  },
  contingency: {
    async defer(doc) {
      return { document: doc.document }
    },
    async report(docs) {
      return {
        event: event('test:contingency', { docs: docs.map((d) => d.externalId) }),
        transmission: answer(authority.documents, 'EVENT'),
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
      return Object.fromEntries(ids.map((id) => [id, answer('up', `STAMP-${id.slice(0, 8)}`)]))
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

/** Deliver messages to the consumer; returns how many it asked to have again. */
async function deliver(ids: string[], through = consumer) {
  let retried = 0
  const messages: QueueMessage[] = ids.map((eventId) => ({
    body: { eventId },
    attempts: 1,
    ack: () => {},
    retry: () => {
      retried++
    },
  }))
  await through({ messages }, env)
  return retried
}

/** A worker that can be killed (`kill -9`): from then on nothing it does reaches the database. */
function mortal() {
  let killed = false
  const dead = () => Promise.reject(new Error('killed'))
  const wrap = <T extends object>(real: T, depth: number): T =>
    new Proxy(real, {
      get(at, key) {
        const value = Reflect.get(at, key)
        if (typeof value === 'function') {
          return (...args: unknown[]) => {
            if (killed) return dead()
            const result = value.apply(at, args)
            return key === 'forTenant' ? wrap(result, 2) : result
          }
        }
        return depth > 0 && value && typeof value === 'object' ? wrap(value, depth - 1) : value
      },
    })
  return {
    kill: () => {
      killed = true
    },
    consumer: createTalaConsumer<Cloudflare.Env>({
      db: (e) => {
        const real = testDb(e)
        return new Proxy(real, {
          get(at, key) {
            if (key === 'run') return at.run.bind(at)
            return Reflect.get(wrap(at, 2), key)
          },
        })
      },
      fiscal: adapter,
      encryptionKey: KEY,
    }),
  }
}

/** Two minutes later: what a killed worker held is free. */
const leasesEnd = (orderId: string) =>
  db.client.fiscalDocument.updateMany({
    where: { orderId, nextAttemptAt: { not: null } },
    data: { nextAttemptAt: new Date(Date.now() - 1) },
  })

const unprocessed = async (orderId: string) =>
  (
    await db.client.domainEvent.findMany({
      where: { orderId, processedAt: null },
      orderBy: { id: 'asc' },
      select: { id: true },
    })
  ).map((r) => r.id)

const processEvents = async (orderId: string) => deliver(await unprocessed(orderId))

type Cafe = Awaited<ReturnType<typeof cafe>>
interface Doc {
  id: string
  externalId: string
  kind: string
  status: string
  number: string | null
  relatedId: string | null
  stamp: string | null
}

async function connected(settings: Record<string, unknown> = {}) {
  Object.assign(authority, {
    documents: 'up',
    invalidations: 'up',
    notes: true,
    invalidated: [],
    asked: 0,
    requests: [],
    repeated: 'this',
    checksReplacement: false,
    says: 'Out of time',
    onAdjust: null,
    onTransmit: null,
    onInvalidate: null,
    onInvalidated: null,
  })
  const ctx = await cafe({ target, pricesIncludeTax: true })
  expect((await ctx.api.put('/fiscal', settings)).status).toBe(200)
  return ctx
}

/** A $7.00 sale paid in cash. */
async function sale({ api, store, ids }: Cafe) {
  const lines = [{ variantId: ids.croissant, quantity: 2 }]
  const order = (await api.post('/orders', { storeId: store.id, lines })).body
  await api.post(`/orders/${order.id}/payments`, { method: 'CASH', amountMinor: order.totalMinor })
  const done = await api.post(`/orders/${order.id}/complete`, {})
  expect(done.status).toBe(200)
  return { id: done.body.id as string, paymentId: done.body.payments[0].id as string }
}

/** Records a refund; its event still waits for `processEvents`. */
async function refund({ api }: Cafe, order: { id: string; paymentId: string }, amountMinor = 700) {
  const res = await api.post(`/orders/${order.id}/refunds`, {
    paymentId: order.paymentId,
    amountMinor,
    reason: 'x',
  })
  expect(res.status).toBe(201)
  return res
}

const documents = async ({ api }: Cafe, query: string): Promise<Doc[]> =>
  (await api.get(`/fiscal-documents?${query}`)).body.data
const invoice = async (ctx: Cafe, order: { id: string }) => {
  const found = (await documents(ctx, `orderId=${order.id}`)).filter(
    (d) => d.kind === 'test:invoice',
  )
  expect(found).toHaveLength(1)
  return found[0] as Doc
}
const notes = async (ctx: Cafe, order: { id: string }) =>
  (await documents(ctx, `orderId=${order.id}`)).filter((d) => d.kind === 'test:note')
const reviews = async ({ api }: Cafe) =>
  (await api.get('/review-items?status=OPEN')).body.data as {
    id: string
    details: Record<string, unknown>
  }[]
const timesInvalidated = (doc: Doc) =>
  authority.invalidated.filter((i) => i.of === doc.externalId).length

describe('the tax work of a refund is never lost', () => {
  it('R1 a full refund before acceptance invalidates the invoice once it is accepted', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await refund(ctx, order)
    // The refund's event comes first: the invoice still waits.
    const ids = await unprocessed(order.id)
    await deliver(ids.slice(-1))
    expect(await invoice(ctx, order)).toMatchObject({ status: 'PENDING' })
    await deliver(ids.slice(0, -1))
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('ACCEPTED')
    expect(authority.asked).toBe(0)

    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    await sweepFiscal(db, services)
    expect(timesInvalidated(doc)).toBe(1)
  })

  it('R1 a refund while the invoice is on its way is seen when the answer arrives', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    const completed = await unprocessed(order.id)
    const sending = gate()
    const release = gate()
    authority.onTransmit = async () => {
      sending.open()
      await release.opened
    }
    const delivery = deliver(completed)
    await sending.opened
    await refund(ctx, order)
    await deliver((await unprocessed(order.id)).filter((id) => !completed.includes(id)))
    expect(await invoice(ctx, order)).toMatchObject({ status: 'PENDING' })
    release.open()
    await delivery
    expect(await invoice(ctx, order)).toMatchObject({ status: 'ACCEPTED' })
    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R2 accepted from a contingency batch: the next sweep does the work', async () => {
    const ctx = await connected()
    authority.documents = 'down'
    const order = await sale(ctx)
    await refund(ctx, order)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('CONTINGENCY')

    authority.documents = 'up'
    await sweepFiscal(db, services)
    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(timesInvalidated(doc)).toBe(1)
  })

  it('R2 accepted by hand: the next sweep signs one invalidation, and waits for its result', async () => {
    const ctx = await connected({ transmission: 'manual' })
    const order = await sale(ctx)
    await refund(ctx, order)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('MANUAL')
    await ctx.api.post(`/fiscal-documents/${doc.id}/result`, { stamp: 'BY-HAND' })

    await ctx.api.post('/fiscal/sweep')
    await ctx.api.post('/fiscal/sweep')
    const events = await documents(ctx, 'kind=test:invalidation')
    expect(events).toEqual([expect.objectContaining({ status: 'MANUAL', relatedId: doc.id })])
    await ctx.api.post(`/fiscal-documents/${events[0]?.id}/result`, { stamp: 'VOID-BY-HAND' })
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    await ctx.api.post('/fiscal/sweep')
    expect(await documents(ctx, 'kind=test:invalidation')).toHaveLength(1)
  })

  it('R3 the authority is down for a full refund: a later sweep invalidates the invoice once', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.invalidations = 'down'
    await refund(ctx, order)
    expect(await processEvents(order.id)).toBe(0)
    await ctx.api.post('/fiscal/sweep')
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('ACCEPTED')
    expect(authority.asked).toBe(2)
    expect(await reviews(ctx)).toEqual([])

    authority.invalidations = 'up'
    await sweepFiscal(db, services) // not due yet: it waits before trying again
    expect(authority.asked).toBe(2)
    await ctx.api.post('/fiscal/sweep')
    await ctx.api.post('/fiscal/sweep')
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(timesInvalidated(doc)).toBe(1)
  })

  it("R3 credentials that don't work: says so once, and keeps trying", async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.invalidations = 'throw'
    await refund(ctx, order)
    await processEvents(order.id)
    await ctx.api.post('/fiscal/sweep')
    const open = await reviews(ctx)
    expect(open.map((r) => r.details)).toEqual([
      expect.objectContaining({
        reason: 'invalidation_failed',
        message: expect.stringContaining('Wrong password'),
      }),
    ])
    authority.invalidations = 'up'
    await ctx.api.post('/fiscal/sweep')
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R4 the database fails in the consumer: the event is tried again', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order)
    const ids = await unprocessed(order.id)
    const broken = createTalaConsumer<Cloudflare.Env>({
      db: (e) => {
        const real = testDb(e)
        return new Proxy(real, {
          get(at, key) {
            if (key !== 'forTenant') return Reflect.get(at, key)
            return (tenantId: string) =>
              new Proxy(at.forTenant(tenantId), {
                get(tdb, k) {
                  if (k !== '$transaction') return Reflect.get(tdb, k)
                  return () => Promise.reject(new Error('connection lost'))
                },
              })
          },
        })
      },
      fiscal: adapter,
      encryptionKey: KEY,
    })
    let retried = 0
    const messages = ids.map((eventId) => ({
      body: { eventId },
      attempts: 1,
      ack: () => {},
      retry: () => {
        retried++
      },
    }))
    await broken({ messages }, env)
    expect(retried).toBe(1)
    expect(await unprocessed(order.id)).toEqual(ids)

    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R5 a sweep and the consumer at the same refund make one note', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 200)
    const ids = await unprocessed(order.id)
    await db.client.fiscalDocument.updateMany({
      where: { orderId: order.id },
      data: { nextAttemptAt: new Date() },
    })

    // The sweep is held while it issues the note, its transaction open.
    const issuing = gate()
    const release = gate()
    let calls = 0
    authority.onAdjust = async () => {
      calls++
      issuing.open()
      if (calls === 1) await release.opened
    }
    const sweep = sweepFiscal(db, services)
    await issuing.opened
    const delivery = deliver(ids)
    // The consumer either waits for the row's lock, or (without one) goes on to a second note.
    for (;;) {
      const [waiting] = await db.client.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`
      if ((waiting?.n ?? 0) > 0 || calls > 1) break
    }
    release.open()
    await Promise.all([sweep, delivery])
    await ctx.api.post('/fiscal/sweep')
    expect(await notes(ctx, order)).toEqual([expect.objectContaining({ status: 'ACCEPTED' })])
    expect((await invoice(ctx, order)).status).toBe('ACCEPTED')
  })

  it('R3 two refunds that undo the sale, processed at the same moment, ask the authority once', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 300)
    await refund(ctx, order, 400)
    const [first, second] = await unprocessed(order.id)
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async () => {
      asking.open()
      if (authority.asked === 1) await release.opened
    }
    const delivery = deliver([first ?? ''])
    await asking.opened
    expect(await deliver([second ?? ''])).toBe(0)
    release.open()
    await delivery
    expect(authority.asked).toBe(1)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('R8 the authority refuses: one review item with the reason, and no more tries', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.invalidations = 'reject'
    await refund(ctx, order)
    await processEvents(order.id)
    await ctx.api.post('/fiscal/sweep')
    await ctx.api.post('/fiscal/sweep')
    expect(authority.asked).toBe(1)
    expect((await reviews(ctx)).map((r) => r.details)).toEqual([
      expect.objectContaining({
        reason: 'invalidation_rejected',
        orderId: order.id,
        message: expect.stringContaining('Out of time'),
      }),
    ])
    // It tells the person what to do.
    const doc = await invoice(ctx, order)
    const text = String((await reviews(ctx))[0]?.details.message)
    expect(text).toContain('Order refunded in full')
    expect(text).toContain(`Look up ${doc.number} at the tax authority`)
    expect(text).toContain('correct the cause and invalidate it from its order')
    expect(text).toContain('set Sending to by hand')

    // A manager can still try again by hand, and that closes the item.
    authority.invalidations = 'up'
    await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('R8 refused because another worker invalidated it first: no review item', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    authority.onInvalidate = async () => {
      authority.onInvalidate = null
      // While a worker holds it, nobody else asks.
      const busy = await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
      expect(busy.status).toBe(409)
      expect(busy.body.error.message).toContain('Wait two minutes')
      expect(authority.asked).toBe(1)
      // This worker takes longer than its lease.
      await leasesEnd(order.id)
      await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
      authority.invalidations = 'reject'
    }
    await refund(ctx, order)
    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(timesInvalidated(doc)).toBe(1)
    expect(await reviews(ctx)).toEqual([])
    const events = await documents(ctx, 'kind=test:invalidation&status=ACCEPTED')
    expect(events).toEqual([expect.objectContaining({ stamp: 'VOID' })])
  })

  it('R8 an older review item about the same invoice does not hide the refusal', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    authority.invalidations = 'reject'
    await refund(ctx, order, 500)
    await processEvents(order.id)
    expect((await reviews(ctx)).map((r) => r.details.reason).sort()).toEqual([
      'invalidation_rejected',
      'partial_refund',
    ])
  })
})

describe('partial refunds', () => {
  it('R5 the same event three times and a sweep: one note for each refund', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    for (const amount of [200, 150]) {
      await refund(ctx, order, amount)
      const ids = await unprocessed(order.id)
      for (let i = 0; i < 3; i++) {
        await db.client.domainEvent.updateMany({
          where: { id: { in: ids } },
          data: { processedAt: null },
        })
        await deliver(ids)
      }
      await ctx.api.post('/fiscal/sweep')
    }
    expect(await notes(ctx, order)).toHaveLength(2)
    expect(await reviews(ctx)).toEqual([])
  })

  it('R5 a document that takes no notes: one review item for each refund, and no number is used', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const [item] = await reviews(ctx)
    expect(item?.details).toMatchObject({ reason: 'partial_refund', orderId: order.id })
    // Closed by a person: it stays closed.
    await ctx.api.post(`/review-items/${item?.id}/resolve`, { status: 'RESOLVED' })
    authority.notes = true
    await refund(ctx, order, 100)
    await processEvents(order.id)
    expect(await reviews(ctx)).toEqual([])
    const made = await notes(ctx, order)
    expect(made).toEqual([expect.objectContaining({ number: 'N-1' })])
    const detail = (await ctx.api.get(`/fiscal-documents/${made[0]?.id}`)).body
    expect(detail.document).toMatchObject({ amountMinor: 100 })
  })

  it('R5 refunds left to a person before items named their refund stay with that person', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const [item] = await reviews(ctx)
    const { refundId: _, ...details } = item?.details ?? {}
    await db.client.reviewItem.update({
      where: { id: item?.id ?? '' },
      data: { details: details as Record<string, string> },
    })
    authority.notes = true
    await refund(ctx, order, 100)
    await processEvents(order.id)
    expect(await notes(ctx, order)).toHaveLength(1)
  })
})

describe('an invoice shows the full sale', () => {
  it('R6 a rejected invoice can be sent again after a partial refund', async () => {
    const ctx = await connected()
    authority.documents = 'reject'
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('REJECTED')

    authority.documents = 'up'
    const resent = await ctx.api.post(`/fiscal-documents/${doc.id}/resend`, {})
    expect(resent.status).toBe(200)
    expect(resent.body).toMatchObject({
      status: 'ACCEPTED',
      document: { total: 700, payments: [{ amountMinor: 700 }] },
    })
    expect(await notes(ctx, order)).toEqual([])
    await sweepFiscal(db, services)
    expect(await notes(ctx, order)).toEqual([expect.objectContaining({ relatedId: doc.id })])
  })

  it('R6 an accepted invoice can be reissued after a partial refund without a note', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const original = await invoice(ctx, order)

    authority.notes = true
    const replaced = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({ status: 'ACCEPTED', document: { total: 700 } })
    await sweepFiscal(db, services)
    expect(await notes(ctx, order)).toEqual([
      expect.objectContaining({ relatedId: replaced.body.id, status: 'ACCEPTED' }),
    ])
  })

  it('R6 a full refund after a rejected replacement invalidates the original', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    authority.documents = 'reject'
    const replaced = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(replaced.body).toMatchObject({ status: 'REJECTED', relatedId: original.id })
    await refund(ctx, order)
    await processEvents(order.id)
    expect(timesInvalidated(original)).toBe(1)
    expect((await ctx.api.get(`/fiscal-documents/${original.id}`)).body.status).toBe('VOIDED')
  })

  it('R6 a refund while a replacement waits goes to the original when that is rejected', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    await ctx.api.put('/fiscal', { transmission: 'manual' })
    const replaced = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(replaced.body.status).toBe('MANUAL')
    await refund(ctx, order, 200)
    await processEvents(order.id)
    await ctx.api.post('/fiscal/sweep')
    expect(await notes(ctx, order)).toEqual([])
    await ctx.api.post(`/fiscal-documents/${replaced.body.id}/result`, {
      rejected: true,
      message: 'Bad NIT',
    })
    await ctx.api.post('/fiscal/sweep')
    expect(await notes(ctx, order)).toEqual([expect.objectContaining({ relatedId: original.id })])
  })

  it('R6 an invoice with a note for a refund is not reissued', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    const res = await ctx.api.post(`/fiscal-documents/${doc.id}/reissue`, {})
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain('Invalidate them first')
    expect((await invoice(ctx, order)).status).toBe('ACCEPTED')
  })

  it('R7 a payment refunded and paid again before the sale completed is not a refund of it', async () => {
    const ctx = await connected()
    const { api, store, ids } = ctx
    const lines = [{ variantId: ids.croissant, quantity: 2 }]
    const order = (await api.post('/orders', { storeId: store.id, lines })).body
    const pay = { method: 'CASH', amountMinor: 700 }
    const first = (await api.post(`/orders/${order.id}/payments`, pay)).body.payments[0]
    await refund(ctx, { id: order.id, paymentId: first.id })
    await api.post(`/orders/${order.id}/payments`, pay)
    expect((await api.post(`/orders/${order.id}/complete`, {})).status).toBe(200)
    await processEvents(order.id)
    await sweepFiscal(db, services)
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('ACCEPTED')
    const detail = (await api.get(`/fiscal-documents/${doc.id}`)).body
    expect(detail.document.payments).toEqual([expect.objectContaining({ amountMinor: 700 })])
    expect(await notes(ctx, order)).toEqual([])
    expect(await reviews(ctx)).toEqual([])
    expect(authority.asked).toBe(0)

    // A later refund of the sale still counts as one.
    const paid = (await api.get(`/orders/${order.id}`)).body.payments.find(
      (p: { id: string }) => p.id !== first.id,
    )
    await refund(ctx, { id: order.id, paymentId: paid.id })
    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })
})

describe('a refund that takes time', () => {
  it('R7 started before the sale completed and done after it: it is a refund of the sale', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 200)
    // As a card refund leaves it: created before the invoice, successful after it.
    await db.client.refund.updateMany({
      where: { paymentId: order.paymentId },
      data: { createdAt: new Date(Date.now() - 3_600_000) },
    })
    await processEvents(order.id)
    expect(await notes(ctx, order)).toHaveLength(1)
  })
})

describe('the environment of the invoice', () => {
  for (const amount of [700, 200]) {
    it(`R3 a production refund of ${amount} waits while the account is in test, then is done`, async () => {
      const ctx = await connected({ production: true })
      const order = await sale(ctx)
      await processEvents(order.id)
      await ctx.api.put('/fiscal', { production: false })
      await refund(ctx, order, amount)
      await processEvents(order.id)
      await ctx.api.post('/fiscal/sweep')
      await sweepFiscal(db, services)
      expect(authority.asked).toBe(0)
      expect(await notes(ctx, order)).toEqual([])
      expect((await reviews(ctx)).map((r) => r.details.reason)).toEqual(['other_environment'])

      await ctx.api.put('/fiscal', { production: true })
      await sweepFiscal(db, services)
      if (amount === 700) {
        expect(authority.invalidated).toEqual([expect.objectContaining({ production: true })])
        expect((await invoice(ctx, order)).status).toBe('VOIDED')
      } else {
        expect(await notes(ctx, order)).toEqual([expect.objectContaining({ status: 'ACCEPTED' })])
      }
      expect(await reviews(ctx)).toEqual([])
    })
  }

  it('R3 work that is due when the account changes to test waits for the change back', async () => {
    const ctx = await connected({ production: true })
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.invalidations = 'down'
    await refund(ctx, order)
    await processEvents(order.id)
    await ctx.api.put('/fiscal', { production: false })
    authority.invalidations = 'up'
    await ctx.api.post('/fiscal/sweep')
    expect(authority.asked).toBe(1)
    await ctx.api.put('/fiscal', { production: true })
    await ctx.api.post('/fiscal/sweep')
    expect(authority.invalidated).toEqual([expect.objectContaining({ production: true })])
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })
})

/** The order's invoices, newest first. */
const invoices = async (ctx: Cafe, order: { id: string }) =>
  (await documents(ctx, `orderId=${order.id}`)).filter((d) => d.kind === 'test:invoice')
const due = async (id: string) =>
  (await db.client.fiscalDocument.findUniqueOrThrow({ where: { id } })).nextAttemptAt
/** Waits until a query of another connection waits for a lock. */
async function somebodyWaits() {
  for (;;) {
    const [waiting] = await db.client.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`
    if ((waiting?.n ?? 0) > 0) return
  }
}

describe('a full refund during a reissue', () => {
  /** A sale with an accepted invoice; `full` records a full refund, whose event then waits. */
  async function refunded() {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    return { ctx, order, original, full: () => refund(ctx, order) }
  }
  const settled = async (ctx: Cafe, order: { id: string }) => {
    for (let i = 0; i < 3; i++) {
      await leasesEnd(order.id)
      await ctx.api.post('/fiscal/sweep')
    }
    const all = await invoices(ctx, order)
    expect(all.map((d) => d.status)).toEqual(all.map(() => 'VOIDED'))
    // One request for each document, and nothing for a person to do.
    expect([...authority.requests].sort()).toEqual(all.map((d) => d.externalId).sort())
    expect(await reviews(ctx)).toEqual([])
  }

  it('R9 the refund is asking when the reissue wants to: the authority is asked once', async () => {
    const { ctx, order, original, full } = await refunded()
    await full()
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async () => {
      asking.open()
      await release.opened
    }
    const delivery = processEvents(order.id)
    await asking.opened
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(200)
    expect(reissued.body.status).toBe('ACCEPTED')
    expect(authority.asked).toBe(1)
    release.open()
    await delivery
    await settled(ctx, order)
  })

  it('R9 the refund invalidates the original while its replacement is on its way', async () => {
    const { ctx, order, original, full } = await refunded()
    await full()
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async () => {
      asking.open()
      await release.opened
    }
    const delivery = processEvents(order.id)
    await asking.opened
    authority.onTransmit = async () => {
      release.open()
      await delivery
    }
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(200)
    await settled(ctx, order)
  })

  it('R9 the reissue is asking when the sale is refunded', async () => {
    const { ctx, order, original, full } = await refunded()
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async (of) => {
      if (of !== original.externalId) return
      asking.open()
      await release.opened
    }
    const reissue = ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    await asking.opened
    await full()
    await processEvents(order.id)
    release.open()
    expect((await reissue).status).toBe(200)
    await settled(ctx, order)
  })

  it('R9 the replacement is invalidated while the reissue asks: refused, and the sweep asks again', async () => {
    const { ctx, order, original, full } = await refunded()
    authority.checksReplacement = true
    authority.onInvalidate = async (of) => {
      if (of !== original.externalId) return
      authority.onInvalidate = null
      await full()
      await processEvents(order.id)
    }
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(422)
    expect(reissued.body.error.message).toContain(`Look up ${original.number}`)
    await leasesEnd(order.id)
    await ctx.api.post('/fiscal/sweep')
    expect((await invoices(ctx, order)).map((d) => d.status)).toEqual(['VOIDED', 'VOIDED'])
    expect(timesInvalidated(original)).toBe(1)
    expect(authority.requests.filter((of) => of === original.externalId)).toHaveLength(2)
    // Nothing is left for a person.
    expect(await reviews(ctx)).toEqual([])
  })

  it('R9 the refund gets no answer: the sweep invalidates the replaced original', async () => {
    const { ctx, order, original, full } = await refunded()
    await full()
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async () => {
      asking.open()
      await release.opened
    }
    authority.invalidations = 'down'
    const delivery = processEvents(order.id)
    await asking.opened
    await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    release.open()
    await delivery
    expect(await due(original.id)).not.toBeNull()
    authority.invalidations = 'up'
    authority.requests = []
    await settled(ctx, order)
  })

  it('R9 a person gets no answer during a reissue: the sweep invalidates the original', async () => {
    const { ctx, order, original } = await refunded()
    const asking = gate()
    const release = gate()
    authority.onInvalidate = async () => {
      asking.open()
      await release.opened
    }
    authority.invalidations = 'down'
    const person = ctx.api.post(`/fiscal-documents/${original.id}/invalidate`, {})
    await asking.opened
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(200)
    release.open()
    expect((await person).status).toBe(503)
    authority.invalidations = 'up'
    await leasesEnd(order.id)
    await sweepFiscal(db, services)
    expect((await invoices(ctx, order)).map((d) => d.status)).toEqual(['ACCEPTED', 'VOIDED'])
    expect(authority.requests).toEqual([original.externalId, original.externalId])
  })

  it('R9 a refusal that names the replacement does not stop the one for the refund', async () => {
    const { ctx, order, original, full } = await refunded()
    await full()
    authority.invalidations = 'reject'
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(422)
    authority.invalidations = 'up'
    authority.requests = []
    await processEvents(order.id)
    await settled(ctx, order)
  })

  it('R9 sent by hand: a reissue adds no second invalidation to send', async () => {
    const { ctx, order, original, full } = await refunded()
    await ctx.api.put('/fiscal', { transmission: 'manual' })
    await full()
    await processEvents(order.id)
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    await ctx.api.post(`/fiscal-documents/${reissued.body.id}/result`, { stamp: 'BY-HAND' })
    const waiting = await documents(ctx, 'kind=test:invalidation&status=MANUAL')
    expect(waiting.filter((e) => e.relatedId === original.id)).toHaveLength(1)
  })

  it('R9 no answer to a person: they can try again at once', async () => {
    const { ctx, original } = await refunded()
    authority.invalidations = 'down'
    const path = `/fiscal-documents/${original.id}/invalidate`
    expect((await ctx.api.post(path, {})).status).toBe(503)
    expect(await due(original.id)).toBeNull()
    authority.invalidations = 'up'
    expect((await ctx.api.post(path, {})).status).toBe(200)
  })

  it('R9 both at the same moment, ten times', async () => {
    for (let round = 0; round < 10; round++) {
      const { ctx, order, original, full } = await refunded()
      const [reissued] = await Promise.all([
        ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {}),
        full().then(() => processEvents(order.id)),
      ])
      expect([200, 409]).toContain(reissued.status)
      await settled(ctx, order)
    }
  })

  it('R9 a replacement invalidated first: the original is invalidated too', async () => {
    const { ctx, order, original, full } = await refunded()
    authority.invalidations = 'down'
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(503)
    authority.invalidations = 'up'
    authority.requests = []
    await full()
    await processEvents(order.id)
    await settled(ctx, order)
  })
})

describe('a worker that is killed while it asks for an invalidation', () => {
  /** Kills the worker before the authority has the request, or after it did it. */
  async function killed(when: 'onInvalidate' | 'onInvalidated') {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order)
    const worker = mortal()
    authority[when] = async () => {
      worker.kill()
      if (when === 'onInvalidate') throw new Error('killed')
    }
    await expect(deliver(await unprocessed(order.id), worker.consumer)).rejects.toThrow('killed')
    authority[when] = null
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('ACCEPTED')
    expect(await documents(ctx, 'kind=test:invalidation')).toEqual([])
    // Nobody starts before its lease ends.
    await ctx.api.post('/fiscal/sweep')
    expect(authority.asked).toBe(1)
    await leasesEnd(order.id)
    return { ctx, order, doc }
  }

  it('R10 before the authority did it: the next sweep asks again', async () => {
    const { ctx, order } = await killed('onInvalidate')
    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('R10 after the authority did it: the document is invalidated, without a stamp', async () => {
    const { ctx, order, doc } = await killed('onInvalidated')
    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
    expect(await documents(ctx, 'kind=test:invalidation')).toEqual([
      expect.objectContaining({
        status: 'ACCEPTED',
        stamp: null,
        relatedId: doc.id,
        lastError: expect.stringContaining('no stamp'),
      }),
    ])
    await ctx.api.post('/fiscal/sweep')
    expect(authority.asked).toBe(2)
  })

  it('R10 a person can invalidate it by hand too', async () => {
    const { ctx, order, doc } = await killed('onInvalidated')
    const done = await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
    expect(done.status).toBe(200)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R10 the first answer arrives after all: one invalidation counts, with its stamp', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order)
    authority.onInvalidated = async () => {
      authority.onInvalidated = null
      await leasesEnd(order.id)
      await ctx.api.post('/fiscal/sweep')
      expect((await invoice(ctx, order)).status).toBe('VOIDED')
    }
    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await documents(ctx, 'kind=test:invalidation&status=ACCEPTED')).toEqual([
      expect.objectContaining({ stamp: 'VOID' }),
    ])
  })

  it('R12 during a reissue, and the answer is not clear: the review item says what to do', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    authority.onInvalidated = () => Promise.reject(new Error('connection lost'))
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(422)
    authority.onInvalidated = null
    authority.repeated = 'unclear'
    // As a killed worker leaves it: its lease ended.
    await db.client.fiscalDocument.update({
      where: { id: original.id },
      data: { nextAttemptAt: new Date(Date.now() - 1) },
    })
    await sweepFiscal(db, services)
    await ctx.api.post('/fiscal/sweep')
    expect(authority.asked).toBe(2)
    const replacement = (await invoices(ctx, order)).find((d) => d.relatedId === original.id)
    expect((await reviews(ctx)).map((r) => r.details)).toEqual([
      expect.objectContaining({ reason: 'invalidation_rejected', documentId: original.id }),
    ])
    const text = String((await reviews(ctx))[0]?.details.message)
    expect(text).toContain(`Document replaced by ${replacement?.number}`)
    expect(text).toContain(`can be ${original.number} or ${replacement?.number}`)
    expect(text).toContain(`Look up ${original.number} at the tax authority`)
    expect(text).toContain('set Sending to by hand')

    // The steps of the item work.
    await ctx.api.put('/fiscal', { transmission: 'manual' })
    await ctx.api.post(`/fiscal-documents/${original.id}/invalidate`, {})
    const [event] = await documents(ctx, 'kind=test:invalidation&status=MANUAL')
    await ctx.api.post(`/fiscal-documents/${event?.id}/result`, { stamp: 'BY-HAND' })
    const now = (await ctx.api.get(`/fiscal-documents/${original.id}`)).body
    expect(now.status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })
})

describe('leases and replacements', () => {
  it('R3 a refund during other work on the same invoice stays due', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order, 200)
    const sending = gate()
    const release = gate()
    authority.onTransmit = async () => {
      sending.open()
      await release.opened
    }
    const first = processEvents(order.id)
    await sending.opened
    // The note is on its way. The rest is refunded: the sale is undone, and its event is processed.
    await refund(ctx, order, 500)
    await deliver((await unprocessed(order.id)).slice(-1))
    release.open()
    await first
    const doc = await invoice(ctx, order)
    expect(doc.status).toBe('ACCEPTED')
    expect(await due(doc.id)).not.toBeNull()
    await leasesEnd(order.id)
    await sweepFiscal(db, services)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R3 a sweep leaves the work that another one started after it made its list', async () => {
    const ctx = await connected()
    const orders = [await sale(ctx), await sale(ctx)]
    authority.invalidations = 'down'
    const docs: Doc[] = []
    for (const order of orders) {
      await processEvents(order.id)
      await refund(ctx, order)
      await processEvents(order.id)
      docs.push(await invoice(ctx, order))
      await leasesEnd(order.id)
    }
    authority.invalidations = 'up'
    authority.requests = []
    const gates = docs.map(() => ({ asking: gate(), release: gate() }))
    authority.onInvalidate = async (of) => {
      const at = gates[docs.findIndex((d) => d.externalId === of)]
      at?.asking.open()
      await at?.release.opened
    }
    const one = sweepFiscal(db, services)
    const first = await Promise.race(gates.map((g, i) => g.asking.opened.then(() => i)))
    const second = 1 - first
    const other = ctx.api.post('/fiscal/sweep')
    await gates[second]?.asking.opened
    gates[first]?.release.open()
    // The first sweep goes on with its list: the second invoice is on it, and is held.
    await Promise.race([
      one,
      (async () => {
        while (authority.requests.length < 3) await new Promise((r) => setTimeout(r, 5))
      })(),
    ])
    expect(authority.requests).toHaveLength(2)
    gates[second]?.release.open()
    await Promise.all([one, other])
    for (const order of orders) expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(authority.requests).toHaveLength(2)
  })

  it('R3 a worker whose lease ended before it asks leaves it to the one that took over', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    await refund(ctx, order)
    const data = { nextAttemptAt: new Date() }
    await db.client.fiscalDocument.update({ where: { id: doc.id }, data })
    let slow: Promise<unknown> = Promise.resolve()
    await db.client.$transaction(async (tx) => {
      const { tenantId } = await tx.fiscalDocument.findUniqueOrThrow({
        where: { id: doc.id },
        select: { tenantId: true },
      })
      await tx.$queryRaw`SELECT id FROM tala.fiscal_account WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`
      slow = sweepFiscal(db, services)
      await somebodyWaits()
      // Another worker has the lease now.
      const taken = { nextAttemptAt: new Date(Date.now() + 60_000) }
      await tx.fiscalDocument.update({ where: { id: doc.id }, data: taken })
    })
    await slow
    expect(authority.asked).toBe(0)
    await leasesEnd(order.id)
    await sweepFiscal(db, services)
    expect(authority.asked).toBe(1)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
  })

  it('R6 a replacement issued just before a note: the refund gets one note, on the replacement', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    await refund(ctx, order, 200)
    await db.client.fiscalDocument.update({
      where: { id: original.id },
      data: { nextAttemptAt: new Date() },
    })
    const replacementId = crypto.randomUUID()
    let sweep: Promise<unknown> = Promise.resolve()
    await db.client.$transaction(async (tx) => {
      // The sweep is about to issue the note: it waits for the account.
      const { tenantId } = await tx.fiscalDocument.findUniqueOrThrow({
        where: { id: original.id },
        select: { tenantId: true },
      })
      await tx.$queryRaw`SELECT id FROM tala.fiscal_account WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`
      sweep = sweepFiscal(db, services)
      await somebodyWaits()
      await tx.$executeRaw`
        INSERT INTO tala.fiscal_document
          (id, tenant_id, store_id, order_id, kind, number, external_id, document, related_id, production, issued_at, updated_at)
        SELECT ${replacementId}::uuid, tenant_id, store_id, order_id, kind, 'I-R', ${replacementId},
          document, id, production, now(), now()
        FROM tala.fiscal_document WHERE id = ${original.id}::uuid`
    })
    await sweep
    expect(await notes(ctx, order)).toEqual([])
    for (let i = 0; i < 3; i++) await ctx.api.post('/fiscal/sweep')
    expect(await notes(ctx, order)).toEqual([expect.objectContaining({ relatedId: replacementId })])
  })

  it('R6 a full refund waits while a replacement is on its way', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    authority.invalidations = 'down'
    await refund(ctx, order)
    await processEvents(order.id)
    await ctx.api.put('/fiscal', { transmission: 'manual' })
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.body.status).toBe('MANUAL')
    await ctx.api.post('/fiscal/sweep')
    expect(await documents(ctx, 'kind=test:invalidation')).toEqual([])
    expect(await due(original.id)).not.toBeNull()
  })
})

describe('the review item of a refused invalidation', () => {
  /** An accepted invoice, and an invalidation of it that was sent by hand and refused. */
  async function pasted(result: Record<string, unknown> = { rejected: true, message: 'Late' }) {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    const paste = async () => {
      await ctx.api.put('/fiscal', { transmission: 'manual' })
      await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
      const [event] = await documents(ctx, 'kind=test:invalidation&status=MANUAL')
      const res = await ctx.api.post(`/fiscal-documents/${event?.id}/result`, result)
      expect(res.status).toBe(200)
      await ctx.api.put('/fiscal', { transmission: 'automatic' })
    }
    await paste()
    return { ctx, order, doc, paste }
  }
  const reasons = async (ctx: Cafe) => (await reviews(ctx)).map((r) => r.details.reason)

  it('R8 recorded by hand: it closes when the document is invalidated', async () => {
    const { ctx, order, doc } = await pasted()
    const open = await reviews(ctx)
    expect(open.map((r) => r.details)).toEqual([
      expect.objectContaining({ reason: 'invalidation_rejected', documentId: doc.id }),
    ])
    expect(String(open[0]?.details.message)).toContain(`refused to invalidate ${doc.number}: Late`)
    await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('R8 refused by hand, for a person and for a refund: one item', async () => {
    const { ctx, order, paste } = await pasted()
    await paste()
    expect(await reasons(ctx)).toEqual(['invalidation_rejected'])
    authority.invalidations = 'reject'
    await refund(ctx, order)
    await processEvents(order.id)
    expect(await reasons(ctx)).toEqual(['invalidation_rejected'])
  })

  it('R8 an item that a person closed does not hide a later refusal', async () => {
    const { ctx, order } = await pasted()
    const [item] = await reviews(ctx)
    await ctx.api.post(`/review-items/${item?.id}/resolve`, { status: 'RESOLVED' })
    authority.invalidations = 'reject'
    await refund(ctx, order)
    await processEvents(order.id)
    const [later] = await reviews(ctx)
    expect(later?.details.message).toContain(
      'Order refunded in full, but the tax authority refused',
    )
    // Closed too: the same refusal doesn't come back.
    await ctx.api.post(`/review-items/${later?.id}/resolve`, { status: 'RESOLVED' })
    await leasesEnd(order.id)
    await db.client.fiscalDocument.updateMany({
      where: { orderId: order.id, status: 'ACCEPTED' },
      data: { nextAttemptAt: new Date() },
    })
    await ctx.api.post('/fiscal/sweep')
    expect(await reviews(ctx)).toEqual([])
    expect(authority.asked).toBe(1)
  })

  it('R12 an unclear answer has its own item next to one about a partial refund', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const doc = await invoice(ctx, order)
    authority.repeated = 'unclear'
    authority.invalidated.push({ of: doc.externalId, production: false })
    const res = await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
    expect(res.status).toBe(422)
    expect((await reasons(ctx)).sort()).toEqual(['invalidation_rejected', 'partial_refund'])
  })

  it('R8 an answer that the database refuses, or a very long one: the item is made', async () => {
    for (const says of ['a\0b', 'a\ud800b', `${'x'.repeat(998)}😀${'x'.repeat(300_000)}`]) {
      const ctx = await connected()
      const order = await sale(ctx)
      await processEvents(order.id)
      authority.invalidations = 'reject'
      authority.says = says
      await refund(ctx, order)
      await processEvents(order.id)
      const [item] = await reviews(ctx)
      expect(item?.details.reason).toBe('invalidation_rejected')
      const text = String(item?.details.message)
      expect(text.length).toBeLessThan(2000)
      expect(text).toContain('Look up')
      const [event] = await documents(ctx, 'kind=test:invalidation')
      const { response } = await db.client.fiscalDocument.findUniqueOrThrow({
        where: { id: event?.id ?? '' },
      })
      expect((response as { list: string[] }).list).toHaveLength(100)
    }
  })

  it('R8 pasted by a person, such an answer has its item too', async () => {
    const { ctx } = await pasted({ rejected: true, message: 'a\0b\ud800' })
    expect(await reasons(ctx)).toEqual(['invalidation_rejected'])
  })

  it('R8 a sale document refused with such an answer has its item too', async () => {
    const ctx = await connected()
    authority.documents = 'reject'
    authority.says = `a\0b\udc00${'x'.repeat(300_000)}`
    const order = await sale(ctx)
    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('REJECTED')
    const [item] = await reviews(ctx)
    expect(item?.details.reason).toBe('rejected')
    expect(String(item?.details.message).length).toBeLessThan(2000)
  })
})

describe('review items that are not true any more', () => {
  it('R11 the rest is refunded after a partial refund: both are closed with the document', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    expect((await reviews(ctx)).map((r) => r.details.reason)).toEqual(['partial_refund'])
    // Not while the document is still valid.
    authority.invalidations = 'down'
    await refund(ctx, order, 500)
    await processEvents(order.id)
    expect((await reviews(ctx)).map((r) => r.details.reason)).toEqual(['partial_refund'])
    authority.invalidations = 'up'
    await ctx.api.post('/fiscal/sweep')
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(await reviews(ctx)).toEqual([])
  })

  it('R11 the rest is refunded after a reissue: the item on the original is closed too', async () => {
    const ctx = await connected()
    const order = await sale(ctx)
    await processEvents(order.id)
    authority.notes = false
    await refund(ctx, order, 200)
    await processEvents(order.id)
    const original = await invoice(ctx, order)
    const reissued = await ctx.api.post(`/fiscal-documents/${original.id}/reissue`, {})
    expect(reissued.status).toBe(200)
    await ctx.api.post('/fiscal/sweep')
    // A refund of the sale is still not reported, on either invoice.
    const open = (await reviews(ctx)).map((r) => [r.details.reason, r.details.documentId])
    expect(open).toHaveLength(2)
    expect(open).toContainEqual(['partial_refund', original.id])
    expect(open).toContainEqual(['partial_refund', reissued.body.id])

    await refund(ctx, order, 500)
    await processEvents(order.id)
    expect((await invoices(ctx, order)).map((d) => d.status)).toEqual(['VOIDED', 'VOIDED'])
    expect(await reviews(ctx)).toEqual([])
  })

  it('R11 the item of another sale stays', async () => {
    const ctx = await connected()
    authority.notes = false
    const other = await sale(ctx)
    await processEvents(other.id)
    await refund(ctx, other, 200)
    await processEvents(other.id)
    const order = await sale(ctx)
    await processEvents(order.id)
    await refund(ctx, order)
    await processEvents(order.id)
    expect((await reviews(ctx)).map((r) => r.details.orderId)).toEqual([other.id])
  })
})
