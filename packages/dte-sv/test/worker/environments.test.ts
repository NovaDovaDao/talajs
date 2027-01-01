import { env } from 'cloudflare:workers'
import { createTalaApp, createTalaConsumer, type QueueMessage } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { describe, expect, it } from 'vitest'
import {
  dteSv,
  HACIENDA_URLS,
  makeTestCertificate,
  mockHacienda,
  signDocument,
} from '../../src/index.js'

/**
 * Hacienda's test and production environments stay apart (openspec: tax-environments). Titles start
 * with the scenario's identifier. Hacienda is the mock; every business and number is made up.
 */

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const NIT = '06142803901121'

const hacienda = mockHacienda({ password: 'api-pw' })
/** Runs once, before an invalidation reaches Hacienda. */
const invalidating: { before: (() => Promise<void>) | null } = { before: null }
const adapter = dteSv({
  fetch: async (input, init) => {
    const before = invalidating.before
    if (before && String(input instanceof Request ? input.url : input).includes('/anulardte')) {
      invalidating.before = null
      await before()
    }
    return hacienda.fetch(input, init)
  },
})
const db = (e: Cloudflare.Env) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' })
const app = createTalaApp<Cloudflare.Env>({
  db,
  auth: serviceToken({ token: SERVICE }),
  fiscal: adapter,
  encryptionKey: KEY,
})
const consumer = createTalaConsumer<Cloudflare.Env>({ db, fiscal: adapter, encryptionKey: KEY })
const testDb = db(env)

async function raw(method: string, path: string, body?: unknown) {
  const res = await app.request(
    path,
    {
      method,
      headers: {
        authorization: `Bearer ${SERVICE}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
  return { status: res.status, text: await res.text() }
}

async function call(method: string, path: string, body?: unknown) {
  const { status, text } = await raw(method, path, body)
  return { status, body: text ? JSON.parse(text) : null }
}

async function processEvents(orderId: string) {
  const rows = await testDb.client.domainEvent.findMany({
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

const address = { departamento: '06', municipio: '23', distrito: '14' }
const settings = {
  issuer: {
    nit: NIT,
    nrc: '1234567',
    nombre: 'CAFÉ DE PRUEBA, S.A. DE C.V.',
    nombreComercial: 'Café de Prueba',
    codActividad: '56101',
    descActividad: 'Restaurantes',
    direccion: { ...address, complemento: 'Calle Inventada 123' },
    telefono: '22223333',
    correo: 'hola@cafe.test',
  },
  responsible: { nombre: 'Ana Pérez', tipoDocumento: '13', numDocumento: '012345678' },
}

/** A made-up café in San Salvador, connected to Hacienda's test environment. */
async function cafe() {
  const t = await call('POST', '/v1/tenants', {
    name: 'Café de Prueba',
    slug: `c-${uuidv7()}`,
    defaultCurrency: 'USD',
    ownerSubject: 'owner',
  })
  const base = `/v1/tenants/${t.body.id}`
  const store = (
    await call('POST', `${base}/stores`, {
      name: 'Centro',
      slug: 'centro',
      currency: 'USD',
      timezone: 'America/El_Salvador',
      pricesIncludeTax: true,
    })
  ).body
  const cert = await makeTestCertificate(NIT, 'cert-pw')
  const setup = await call('PUT', `${base}/fiscal`, {
    ...settings,
    apiPassword: 'api-pw',
    certificate: cert.xml,
    certificatePassword: 'cert-pw',
  })
  expect(setup.status, JSON.stringify(setup.body)).toBe(200)
  await call('PATCH', `${base}/stores/${store.id}`, {
    fiscal: { codEstable: 'M001', codEstableMH: 'M001', codPuntoVenta: 'P001' },
  })
  const business = (
    await call('POST', `${base}/tax-profiles`, {
      taxId: '06140101001010',
      registration: '7654321',
      legalName: 'EMPRESA COMPRADORA, S.A.',
      activityCode: '62010',
      activity: 'Programación informática',
      address: { ...address, line: 'Calle Inventada 456' },
    })
  ).body
  return { base, store, business }
}
type Cafe = Awaited<ReturnType<typeof cafe>>

const change = async (c: Cafe, production: boolean) => {
  const res = await call('PUT', `${c.base}/fiscal`, { ...settings, production })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body
}

/** A completed sale, its document answered by Hacienda unless `send` is false. */
async function sale(c: Cafe, { business = false, send = true } = {}) {
  const order = (
    await call('POST', `${c.base}/orders`, {
      storeId: c.store.id,
      lines: [{ name: 'Latte', unitPriceMinor: 350 }],
    })
  ).body
  await call('POST', `${c.base}/orders/${order.id}/payments`, {
    method: 'CASH',
    amountMinor: order.totalMinor,
  })
  const done = await call(
    'POST',
    `${c.base}/orders/${order.id}/complete`,
    business ? { taxProfileId: c.business.id } : {},
  )
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  if (send) {
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${done.body.fiscal.id}`)).body
    expect(doc.status, doc.lastError).toBe('ACCEPTED')
  }
  return done.body
}

async function refund(c: Cafe, order: any) {
  await call('POST', `${c.base}/orders/${order.id}/refunds`, {
    paymentId: order.payments[0].id,
    amountMinor: order.payments[0].amountMinor,
    reason: 'Wrong order',
  })
  await processEvents(order.id)
  const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
  expect(doc.status).toBe('VOIDED')
}

/** A month's file as rows of columns. The month is Hacienda's: San Salvador's date. */
async function book(c: Cafe, id: string) {
  const month = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 7)
  const { status, text } = await raw('GET', `${c.base}/fiscal/exports/${id}?month=${month}`)
  expect(status).toBe(200)
  return text
    .split('\r\n')
    .filter(Boolean)
    .map((line) => line.split(';'))
}
const code = (order: { fiscal: { externalId: string } }) => order.fiscal.externalId

describe('the tax return contains one environment', () => {
  it('B1 a month with a test and a production document exports only the production one', async () => {
    const c = await cafe()
    await sale(c)
    await sale(c, { business: true })
    await change(c, true)
    const invoice = await sale(c)
    const credit = await sale(c, { business: true })

    const consumers = await book(c, 'ventas-consumidor-final')
    expect(consumers.map((r) => [r[7], r[8], r[19]])).toEqual([
      [code(invoice), code(invoice), '3.50'],
    ])
    const taxpayers = await book(c, 'ventas-contribuyentes')
    expect(taxpayers.map((r) => r[5])).toEqual([code(credit).replace(/-/g, '')])
    expect(await book(c, 'documentos-anulados')).toEqual([])
  })

  it('B2 the voided documents contain only the production invalidation', async () => {
    const c = await cafe()
    await refund(c, await sale(c))
    await change(c, true)
    const voided = await sale(c)
    await refund(c, voided)
    expect((await book(c, 'documentos-anulados')).map((r) => r[9])).toEqual([code(voided)])
    expect(await book(c, 'ventas-consumidor-final')).toEqual([])
  })
})

describe('a reissue that the change to test interrupts', () => {
  it('F8 the sale counts twice until the original is invalidated, and a review item says so', async () => {
    const c = await cafe()
    await change(c, true)
    const { fiscal } = await sale(c)
    invalidating.before = async () => {
      await change(c, false)
      throw new TypeError('fetch failed: no answer')
    }
    const answer = await call('POST', `${c.base}/fiscal-documents/${fiscal.id}/reissue`, {
      taxProfileId: null,
    })
    expect(answer.status).toBe(503)
    expect(answer.body.error.message).toContain(
      `Tala has no confirmation that ${fiscal.number} was invalidated`,
    )
    const open = async () =>
      (await call('GET', `${c.base}/review-items?status=OPEN`)).body.data.map((r: any) => [
        r.subjectId,
        r.details.reason,
      ])
    expect(await open()).toEqual([[fiscal.id, 'original_still_valid']])

    await change(c, true)
    const total = async () => (await book(c, 'ventas-consumidor-final')).map((r) => r[19])
    expect(await total()).toEqual(['7.00'])
    expect(await open()).toHaveLength(1)
    const done = await call('POST', `${c.base}/fiscal-documents/${fiscal.id}/invalidate`, {})
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(await total()).toEqual(['3.50'])
    expect(await open()).toEqual([])
    expect((await book(c, 'documentos-anulados')).map((r) => r[9])).toEqual([code({ fiscal })])
  })
})

describe('the reason of an invalidation by hand', () => {
  /** What Hacienda received for a document: the last invalidation, as it was signed. */
  function received(original: string) {
    const events = hacienda.requests
      .filter((r) => r.path === '/fesv/anulardte')
      .map((r) => {
        const [, body = ''] = (r.body as { documento: string }).documento.split('.')
        const bytes = atob(body.replace(/-/g, '+').replace(/_/g, '/'))
        return JSON.parse(
          new TextDecoder().decode(Uint8Array.from(bytes, (ch) => ch.charCodeAt(0))),
        )
      })
      .filter((e) => e.documento.codigoGeneracion === original)
    expect(events).toHaveLength(1)
    return {
      ambiente: events[0].identificacion.ambiente,
      tipoAnulacion: events[0].motivo.tipoAnulacion,
      codigoGeneracionR: events[0].documento.codigoGeneracionR,
    }
  }
  const reissue = (c: Cafe, id: string) =>
    call('POST', `${c.base}/fiscal-documents/${id}/reissue`, { taxProfileId: null })
  async function invalidate(c: Cafe, id: string) {
    const done = await call('POST', `${c.base}/fiscal-documents/${id}/invalidate`, {})
    expect([done.status, done.body.status], JSON.stringify(done.body)).toEqual([200, 'VOIDED'])
  }

  /** A sale whose reissue stopped before Hacienda got the invalidation: both are valid. */
  async function replaced(c: Cafe) {
    const { fiscal } = await sale(c)
    invalidating.before = async () => {
      throw new TypeError('fetch failed: no answer')
    }
    expect((await reissue(c, fiscal.id)).status).toBe(503)
    const replacement = await testDb.client.fiscalDocument.findFirstOrThrow({
      where: { relatedId: fiscal.id },
    })
    expect(replacement.status).toBe('ACCEPTED')
    return { original: fiscal, replacement }
  }

  for (const [production, ambiente] of [
    [true, '01'],
    [false, '00'],
  ] as const) {
    it(`F10 Hacienda gets reason 1 and the replacement, as from a reissue (${ambiente})`, async () => {
      const c = await cafe()
      await change(c, production)
      const automatic = await sale(c)
      const reissued = await reissue(c, automatic.fiscal.id)
      expect(reissued.status).toBe(200)
      expect(received(code(automatic))).toEqual({
        ambiente,
        tipoAnulacion: 1,
        codigoGeneracionR: reissued.body.externalId,
      })

      const { original, replacement } = await replaced(c)
      await invalidate(c, original.id)
      expect(received(original.externalId)).toEqual({
        ambiente,
        tipoAnulacion: 1,
        codigoGeneracionR: replacement.externalId,
      })
    })
  }

  it('F11 Hacienda gets reason 2 and no replacement when none is accepted here', async () => {
    const c = await cafe()
    await change(c, true)
    const rescinded = { ambiente: '01', tipoAnulacion: 2, codigoGeneracionR: null }
    const alone = await sale(c)
    await invalidate(c, alone.fiscal.id)
    expect(received(code(alone))).toEqual(rescinded)

    for (const data of [{ status: 'REJECTED' }, { production: false }] as const) {
      const { original, replacement } = await replaced(c)
      await testDb.client.fiscalDocument.update({ where: { id: replacement.id }, data })
      await invalidate(c, original.id)
      expect(received(original.externalId), JSON.stringify(data)).toEqual(rescinded)
    }
  })
})

describe('numbers', () => {
  it('G1 test and production have their own control numbers', async () => {
    const c = await cafe()
    const numbers: string[] = []
    for (const [production, sales] of [
      [false, 3],
      [true, 1],
      [false, 1],
      [true, 1],
    ] as const) {
      await change(c, production)
      for (let i = 0; i < sales; i++) {
        const { fiscal } = await sale(c)
        numbers.push(`${fiscal.production ? '01' : '00'} ${fiscal.number}`)
      }
    }
    expect(numbers).toEqual([
      '00 DTE-01-M001P001-000000000000001',
      '00 DTE-01-M001P001-000000000000002',
      '00 DTE-01-M001P001-000000000000003',
      '01 DTE-01-M001P001-000000000000001',
      '00 DTE-01-M001P001-000000000000004',
      '01 DTE-01-M001P001-000000000000002',
    ])
  })
})

describe('a closed document', () => {
  it('says so on the receipt', async () => {
    const c = await cafe()
    const order = await sale(c, { send: false })
    expect((await change(c, true)).closedTestDocuments).toBe(1)
    const { fiscal } = (await call('GET', `${c.base}/orders/${order.id}`)).body
    expect(fiscal.status).toBe('CLOSED')
    expect(fiscal.receipt).toContainEqual({
      label: 'Sello de recepción',
      value: 'Cerrado (prueba)',
    })
  })
})

describe('the mock of Hacienda', () => {
  it('C6 rejects a document or event made for the other environment', async () => {
    const mock = mockHacienda()
    const { privateKey } = await makeTestCertificate(NIT, 'x')
    const signed = (ambiente: string, more: object = {}) => {
      const codigoGeneracion = crypto.randomUUID().toUpperCase()
      return signDocument(
        { identificacion: { ambiente, tipoDte: '01', codigoGeneracion }, ...more },
        privateKey,
      ).then((jws) => ({ codigoGeneracion, jws }))
    }
    const post = async (base: string, path: string, body: unknown) => {
      const res = await mock.fetch(`${base}${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer mock', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return (await res.json()) as any
    }

    for (const at of ['00', '01'] as const) {
      const other = at === '00' ? '01' : '00'
      const url = HACIENDA_URLS[at]

      // A document: what the request says doesn't matter, only what was signed.
      const wrong = await signed(other)
      const refused = await post(url, '/fesv/recepciondte', { ambiente: at, documento: wrong.jws })
      expect(refused).toMatchObject({ estado: 'RECHAZADO', selloRecibido: null })
      expect(refused.descripcionMsg).toBe(`El ambiente ${other} no corresponde a ${at}`)
      expect(mock.documents.has(wrong.codigoGeneracion)).toBe(false)
      const right = await signed(at)
      const taken = await post(url, '/fesv/recepciondte', { ambiente: at, documento: right.jws })
      expect(taken).toMatchObject({ estado: 'PROCESADO', selloRecibido: expect.any(String) })

      // A batch: each document by itself.
      const inBatch = { wrong: await signed(other), right: await signed(at) }
      const batch = await post(url, '/fesv/recepcionlote', {
        ambiente: at,
        documentos: [inBatch.wrong.jws, inBatch.right.jws],
      })
      const results = await (
        await mock.fetch(`${url}/fesv/recepcion/consultadtelote/${batch.codigoLote}`, {
          headers: { authorization: 'Bearer mock' },
        })
      ).json()
      expect(results).toMatchObject({
        procesados: [{ codigoGeneracion: inBatch.right.codigoGeneracion }],
        rechazados: [{ codigoGeneracion: inBatch.wrong.codigoGeneracion, selloRecibido: null }],
      })
      expect(mock.documents.has(inBatch.wrong.codigoGeneracion)).toBe(false)

      // A contingency event.
      const report = async (ambiente: string) =>
        post(url, '/fesv/contingencia', { documento: (await signed(ambiente)).jws })
      expect(await report(other)).toMatchObject({ estado: 'RECHAZADO', selloRecibido: null })
      expect(await report(at)).toMatchObject({ estado: 'RECIBIDO' })

      // An invalidation: the document stays valid.
      const voiding = async (ambiente: string) =>
        post(url, '/fesv/anulardte', {
          ambiente: at,
          documento: (
            await signed(ambiente, { documento: { codigoGeneracion: right.codigoGeneracion } })
          ).jws,
        })
      expect(await voiding(other)).toMatchObject({ estado: 'RECHAZADO', selloRecibido: null })
      expect(mock.documents.get(right.codigoGeneracion)?.invalidated).toBe(false)
      expect(await voiding(at)).toMatchObject({ estado: 'PROCESADO' })

      expect(new Set(mock.requests.splice(0).map((r) => r.ambiente))).toEqual(new Set([at]))
    }

    // Another address (a proxy, a local server) isn't checked.
    const doc = await signed('01')
    expect(
      await post('https://hacienda.test', '/fesv/recepciondte', { documento: doc.jws }),
    ).toMatchObject({ estado: 'PROCESADO' })
  })
})
