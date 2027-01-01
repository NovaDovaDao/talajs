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
  batches: new Map<string, string[]>(),
  /** Runs while a note is being issued, inside its transaction. */
  onAdjust: null as null | (() => Promise<void>),
  /** Runs while a document, or an invalidation, is on its way. */
  onTransmit: null as null | (() => Promise<void>),
  onInvalidate: null as null | (() => Promise<void>),
}

const answer = (mode: string, stamp: string): Transmission =>
  mode === 'down'
    ? { status: 'UNREACHABLE', message: 'timeout', signed: null }
    : mode === 'reject'
      ? { status: 'REJECTED', message: 'Out of time', signed: 'sig', response: {} }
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
    await authority.onInvalidate?.()
    if (authority.invalidations === 'throw') throw new Error('Wrong password')
    const transmission = answer(authority.invalidations, 'VOID')
    if (transmission.status === 'ACCEPTED') {
      authority.invalidated.push({ of: doc.externalId, production: account.production })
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
async function deliver(ids: string[]) {
  let retried = 0
  const messages: QueueMessage[] = ids.map((eventId) => ({
    body: { eventId },
    attempts: 1,
    ack: () => {},
    retry: () => {
      retried++
    },
  }))
  await consumer({ messages }, env)
  return retried
}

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
}

async function connected(settings: Record<string, unknown> = {}) {
  Object.assign(authority, {
    documents: 'up',
    invalidations: 'up',
    notes: true,
    invalidated: [],
    asked: 0,
    onAdjust: null,
    onTransmit: null,
    onInvalidate: null,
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

    // A manager can still try again by hand, and that closes the item.
    authority.invalidations = 'up'
    const doc = await invoice(ctx, order)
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
      await ctx.api.post(`/fiscal-documents/${doc.id}/invalidate`, {})
      authority.invalidations = 'reject'
    }
    await refund(ctx, order)
    await processEvents(order.id)
    expect((await invoice(ctx, order)).status).toBe('VOIDED')
    expect(timesInvalidated(doc)).toBe(1)
    expect(await reviews(ctx)).toEqual([])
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
