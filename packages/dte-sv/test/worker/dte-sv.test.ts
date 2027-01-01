import { env } from 'cloudflare:workers'
import {
  createTalaApp,
  createTalaConsumer,
  type EmailMessage,
  type QueueMessage,
  sweepFiscal,
} from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { describe, expect, it } from 'vitest'
import { dteSv, makeTestCertificate, mockHacienda, verifyDocument } from '../../src/index.js'

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const NIT = '06142803901121'

let down = false
const hacienda = mockHacienda({ password: 'api-pw', down: () => down })
/** Hacienda gets the next invalidation and does it, but its answer never arrives. */
let loseAnswer = false
/** Hacienda does nothing with an invalidation, and answers it with these words. */
let refuseWith: null | Record<string, unknown> = null
const adapter = dteSv({
  fetch: async (input, init) => {
    if (refuseWith && String(input).endsWith('/fesv/anulardte')) {
      const jws = JSON.parse(String(init?.body)).documento as string
      const event = JSON.parse(
        atob((jws.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')),
      )
      return Response.json(refusal(event.identificacion.codigoGeneracion, refuseWith))
    }
    const res = await hacienda.fetch(input, init)
    if (loseAnswer && String(input).endsWith('/fesv/anulardte')) {
      loseAnswer = false
      throw new TypeError('connection reset')
    }
    return res
  },
})
const refusal = (codigoGeneracion: string, fields: Record<string, unknown>) => ({
  version: 2,
  estado: 'RECHAZADO',
  codigoGeneracion,
  selloRecibido: null,
  codigoMsg: '015',
  descripcionMsg: 'DOCUMENTO SE ENCUENTRA INVALIDADO',
  observaciones: [],
  ...fields,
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

async function call(method: string, path: string, body?: unknown) {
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
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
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

const issuer = {
  nit: '0614-280390-112-1',
  nrc: '123456-7',
  nombre: 'CAFÉ DE PRUEBA, S.A. DE C.V.',
  nombreComercial: 'Café de Prueba',
  codActividad: '56101',
  descActividad: 'Restaurantes',
  direccion: {
    departamento: '06',
    municipio: '23',
    distrito: '14',
    complemento: 'Calle La Mascota 123',
  },
  telefono: '22223333',
  correo: 'hola@cafe.test',
}
const responsible = { nombre: 'Ana Pérez', tipoDocumento: '13', numDocumento: '01234567-8' }

/** A café in San Salvador: prices include IVA, a $3.50 latte, connected to Hacienda (test). */
async function cafe() {
  down = false
  const t = await call('POST', '/v1/tenants', {
    name: 'Café de Prueba',
    slug: `c-${uuidv7()}`,
    defaultCurrency: 'USD',
    ownerSubject: 'owner',
  })
  const base = `/v1/tenants/${t.body.id}`
  const storeRes = await call('POST', `${base}/stores`, {
    name: 'Centro',
    slug: 'centro',
    currency: 'USD',
    timezone: 'America/El_Salvador',
    pricesIncludeTax: true,
  })
  expect(storeRes.status, JSON.stringify(storeRes.body)).toBe(201)
  const store = storeRes.body
  const iva = (await call('POST', `${base}/tax-rates`, { name: 'IVA', rateBps: 1300 })).body
  const latte = (
    await call('POST', `${base}/items`, {
      name: 'Latte',
      taxRateId: iva.id,
      variants: [{ name: 'Regular', priceMinor: 350 }],
    })
  ).body
  const cert = await makeTestCertificate(NIT, 'cert-pw')
  const setup = await call('PUT', `${base}/fiscal`, {
    issuer,
    responsible,
    apiPassword: 'api-pw',
    certificate: cert.xml,
    certificatePassword: 'cert-pw',
  })
  expect(setup.status, JSON.stringify(setup.body)).toBe(200)
  const codes = await call('PATCH', `${base}/stores/${store.id}`, {
    fiscal: { codEstable: 'M001', codEstableMH: 'M001', codPuntoVenta: 'P001' },
  })
  expect(codes.status, JSON.stringify(codes.body)).toBe(200)
  return { base, store, latte, cert }
}

async function sale(c: Awaited<ReturnType<typeof cafe>>, complete: Record<string, unknown> = {}) {
  const order = (
    await call('POST', `${c.base}/orders`, {
      storeId: c.store.id,
      lines: [{ variantId: c.latte.variants[0].id, quantity: 2 }],
    })
  ).body
  await call('POST', `${c.base}/orders/${order.id}/payments`, {
    method: 'CASH',
    amountMinor: order.totalMinor,
  })
  const done = await call('POST', `${c.base}/orders/${order.id}/complete`, complete)
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  return done.body
}

describe('connecting', () => {
  it('checks the issuer details and that the certificate is theirs, and signs in', async () => {
    const { base } = await cafe()
    const other = await makeTestCertificate('06140000000000', 'x')
    const wrong = await call('PUT', `${base}/fiscal`, {
      issuer,
      responsible,
      certificate: other.xml,
      certificatePassword: 'x',
    })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error.message).toMatch(/certificate is for NIT 06140000000000/)
    const badCode = await call('PUT', `${base}/fiscal`, {
      issuer: { ...issuer, nrc: 'abc' },
      responsible,
    })
    expect(badCode.body.error.message).toMatch(/NRC/)
    const account = (await call('GET', `${base}/fiscal`)).body
    expect(account).toMatchObject({
      status: 'ACTIVE',
      production: false,
      config: { issuer: { nit: NIT, nrc: '1234567' } },
    })
    expect(JSON.stringify(account)).not.toMatch(/cert-pw|api-pw|PRIVATE/)
    expect((await call('POST', `${base}/fiscal/check`)).body).toEqual({ ok: true, message: null })
  })
})

describe('selling', () => {
  it('issues a consumer invoice per sale, signed with the business certificate and stamped', async () => {
    const c = await cafe()
    const order = await sale(c)
    expect(order.fiscal).toMatchObject({
      kind: 'sv:01',
      label: 'Factura',
      number: 'DTE-01-M001P001-000000000000001',
      status: 'PENDING',
    })
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
    expect(doc.status).toBe('ACCEPTED')
    expect(doc.stamp).toHaveLength(40)
    expect(await verifyDocument(doc.signed, c.cert.publicKey)).toEqual(doc.document)
    expect(doc.document.resumen).toMatchObject({ totalGravada: 7, totalIva: 0.81, totalPagar: 7 })
    expect(doc.receipt).toContainEqual({ label: 'Sello de recepción', value: doc.stamp })
    expect(doc.qrUrl).toBe(
      `https://admin.factura.gob.sv/consultaPublica?ambiente=00&codGen=${doc.externalId}&fechaEmi=${doc.document.identificacion.fecEmi}`,
    )
    expect((await sale(c)).fiscal.number).toBe('DTE-01-M001P001-000000000000002')

    // The month's F-07 consumer annex, as Hacienda's upload takes it.
    const month = doc.document.identificacion.fecEmi.slice(0, 7)
    const res = await app.request(
      `${c.base}/fiscal/exports/ventas-consumidor-final?month=${month}`,
      { headers: { authorization: `Bearer ${SERVICE}` } },
      env,
    )
    expect(res.headers.get('content-disposition')).toContain(`anexo2_${month.replace('-', '')}.csv`)
    const line = (await res.text()).split('\r\n')[0]?.split(';') ?? []
    expect(line[7]).toBe(doc.externalId)
    expect(line[13]).toBe('7.00')
    expect(line.at(-1)).toBe('2')
  })

  it('issues a tax-credit invoice for a business, on its own sequence', async () => {
    const c = await cafe()
    const bad = await call('POST', `${c.base}/tax-profiles`, {
      taxId: '06140101001010',
      legalName: 'Empresa',
    })
    expect(bad.status).toBe(400) // NRC, activity and address are required for a CCF
    const profile = (
      await call('POST', `${c.base}/tax-profiles`, {
        taxId: '0614-010100-101-0',
        registration: '765432-1',
        legalName: 'EMPRESA COMPRADORA, S.A.',
        activityCode: '62010',
        activity: 'Programación informática',
        address: { departamento: '06', municipio: '23', distrito: '14', line: 'Col. Escalón' },
        email: 'compras@empresa.test',
      })
    ).body
    const order = await sale(c, { taxProfileId: profile.id })
    expect(order.fiscal).toMatchObject({ kind: 'sv:03', number: 'DTE-03-M001P001-000000000000001' })
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
    expect(doc.status).toBe('ACCEPTED')
    expect(doc.document.receptor).toMatchObject({ nit: '06140101001010', nrc: '7654321' })
    expect(doc.document.resumen).toMatchObject({ totalGravada: 6.19, montoTotalOperacion: 7 })
  })

  it('invalidates the invoice when the sale is refunded in full', async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
    await call('POST', `${c.base}/orders/${order.id}/refunds`, {
      paymentId: order.payments[0].id,
      amountMinor: order.payments[0].amountMinor,
      reason: 'Wrong order',
    })
    await processEvents(order.id)
    expect((await call('GET', `${c.base}/fiscal-documents/${doc.id}`)).body.status).toBe('VOIDED')
    expect(hacienda.documents.get(doc.externalId)?.invalidated).toBe(true)
    const events = (await call('GET', `${c.base}/fiscal-documents?kind=sv:invalidation`)).body.data
    expect(events[0]).toMatchObject({ status: 'ACCEPTED', relatedId: doc.id })
  })
})

describe('an invalidation whose answer was lost', () => {
  const requests = () => hacienda.requests.filter((r) => r.path === '/fesv/anulardte').length
  const events = async (c: Awaited<ReturnType<typeof cafe>>) =>
    (await call('GET', `${c.base}/fiscal-documents?kind=sv:invalidation`)).body.data
  const get = async (c: Awaited<ReturnType<typeof cafe>>, id: string) =>
    (await call('GET', `${c.base}/fiscal-documents/${id}`)).body
  const openItems = async (c: Awaited<ReturnType<typeof cafe>>) =>
    (await call('GET', `${c.base}/review-items?status=OPEN`)).body.data
  async function voidedBook(c: Awaited<ReturnType<typeof cafe>>, month: string) {
    const res = await app.request(
      `${c.base}/fiscal/exports/documentos-anulados?month=${month}`,
      { headers: { authorization: `Bearer ${SERVICE}` } },
      env,
    )
    return (await res.text()).split('\r\n').filter(Boolean)
  }

  it('R10 a full refund: the refusal of the second one proves it, and the books have it once', async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    const before = requests()
    loseAnswer = true
    await call('POST', `${c.base}/orders/${order.id}/refunds`, {
      paymentId: order.payments[0].id,
      amountMinor: order.payments[0].amountMinor,
      reason: 'x',
    })
    await processEvents(order.id)
    const doc = await get(c, order.fiscal.id)
    expect(doc.status).toBe('ACCEPTED')
    expect(hacienda.documents.get(doc.externalId)?.invalidated).toBe(true)

    await call('POST', `${c.base}/fiscal/sweep`)
    await call('POST', `${c.base}/fiscal/sweep`)
    expect(requests() - before).toBe(2)
    expect((await get(c, doc.id)).status).toBe('VOIDED')
    expect(await events(c)).toEqual([
      expect.objectContaining({ status: 'ACCEPTED', stamp: null, relatedId: doc.id }),
    ])
    expect(await openItems(c)).toEqual([])
    const book = await voidedBook(c, doc.document.identificacion.fecEmi.slice(0, 7))
    expect(book).toEqual([expect.stringContaining(doc.externalId)])
  })

  it('R10 a reissue: Invalidate by hand finishes it', async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    loseAnswer = true
    const reissued = await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/reissue`, {})
    expect(reissued.status).toBe(503)
    const done = await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect((await get(c, order.fiscal.id)).status).toBe('VOIDED')
  })

  it("R10 sent by hand: Hacienda's pasted answer proves it too", async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    loseAnswer = true
    await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    await call('PUT', `${c.base}/fiscal`, { issuer, responsible, transmission: 'manual' })
    await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    const [event] = await events(c)
    expect(event.status).toBe('MANUAL')
    const recorded = await call('POST', `${c.base}/fiscal-documents/${event.id}/result`, {
      response: {
        estado: 'RECHAZADO',
        codigoGeneracion: event.externalId,
        selloRecibido: null,
        codigoMsg: '015',
        descripcionMsg: 'DOCUMENTO SE ENCUENTRA INVALIDADO',
      },
    })
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200)
    expect(recorded.body).toMatchObject({ status: 'ACCEPTED', stamp: null })
    expect((await get(c, order.fiscal.id)).status).toBe('VOIDED')
    expect(await openItems(c)).toEqual([])
  })
})

type Sale = Awaited<ReturnType<typeof sale>>

describe('a refusal that does not prove that the document is invalidated', () => {
  // `test/unit/already-invalidated.test.ts` has every form.
  const other = {
    descripcionMsg: `[documento.codigoGeneracion] ${crypto.randomUUID()} DOCUMENTO SE ENCUENTRA INVALIDADO`,
  }
  const state = async (c: Awaited<ReturnType<typeof cafe>>, id: string) => ({
    status: (await call('GET', `${c.base}/fiscal-documents/${id}`)).body.status,
    items: (await call('GET', `${c.base}/review-items?status=OPEN`)).body.data.map(
      (i: { details: { reason: string; message: string } }) => i.details,
    ),
  })
  const toLookUp = (reason: string, number: string) => [
    expect.objectContaining({
      reason,
      message: expect.stringContaining(`Look up ${number} at the tax authority`),
    }),
  ]

  it('R12 a refund, a reissue and a person: the document stays valid, with a review item', async () => {
    const refund = async (c: Awaited<ReturnType<typeof cafe>>, order: Sale) => {
      await call('POST', `${c.base}/orders/${order.id}/refunds`, {
        paymentId: order.payments[0].id,
        amountMinor: order.payments[0].amountMinor,
        reason: 'x',
      })
      await processEvents(order.id)
    }
    const ask = (action: string) => async (c: Awaited<ReturnType<typeof cafe>>, order: Sale) => {
      const res = await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/${action}`, {})
      expect(res.status).toBe(422)
      expect(res.body.error.message).toContain('Look up')
    }
    for (const act of [refund, ask('reissue'), ask('invalidate')]) {
      const c = await cafe()
      const order = await sale(c)
      await processEvents(order.id)
      refuseWith = other
      await act(c, order)
      await call('POST', `${c.base}/fiscal/sweep`)
      refuseWith = null
      const { status, items } = await state(c, order.fiscal.id)
      expect(status).toBe('ACCEPTED')
      expect(items).toEqual(toLookUp('invalidation_rejected', order.fiscal.number))
      expect(items[0].message).toContain("Tala can't confirm")
    }
  })

  it('R12 an accepted answer about another event: the document stays valid, with a review item', async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    refuseWith = {
      estado: 'PROCESADO',
      selloRecibido: 'ANOTHER',
      codigoGeneracion: crypto.randomUUID().toUpperCase(),
      codigoMsg: '001',
      descripcionMsg: 'Recibido',
    }
    const res = await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    refuseWith = null
    expect(res.status).toBe(422)
    const { status, items } = await state(c, order.fiscal.id)
    expect(status).toBe('ACCEPTED')
    expect(items).toEqual(toLookUp('invalidation_rejected', order.fiscal.number))
  })

  it('R12 pasted by a person: the document stays valid, with a review item', async () => {
    const c = await cafe()
    const order = await sale(c)
    await processEvents(order.id)
    await call('PUT', `${c.base}/fiscal`, { issuer, responsible, transmission: 'manual' })
    await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    const [event] = (await call('GET', `${c.base}/fiscal-documents?kind=sv:invalidation`)).body.data
    const recorded = await call('POST', `${c.base}/fiscal-documents/${event.id}/result`, {
      response: refusal(event.externalId, other),
    })
    expect(recorded.body.status).toBe('REJECTED')
    const { status, items } = await state(c, order.fiscal.id)
    expect(status).toBe('ACCEPTED')
    expect(items).toEqual(toLookUp('invalidation_rejected', order.fiscal.number))
  })
})

describe('credit notes', () => {
  it('issues a credit note for a partial refund on a tax-credit invoice, and books it', async () => {
    const c = await cafe()
    const profile = (
      await call('POST', `${c.base}/tax-profiles`, {
        taxId: '0614-010100-101-0',
        registration: '765432-1',
        legalName: 'EMPRESA COMPRADORA, S.A.',
        activityCode: '62010',
        activity: 'Programación informática',
        address: { departamento: '06', municipio: '23', distrito: '14', line: 'Col. Escalón' },
      })
    ).body
    const order = await sale(c, { taxProfileId: profile.id })
    await processEvents(order.id)
    await call('POST', `${c.base}/orders/${order.id}/refunds`, {
      paymentId: order.payments[0].id,
      amountMinor: 350,
      reason: 'One latte returned',
    })
    await processEvents(order.id)
    const notes = (await call('GET', `${c.base}/fiscal-documents?kind=sv:05`)).body.data
    expect(notes).toHaveLength(1)
    const note = (await call('GET', `${c.base}/fiscal-documents/${notes[0].id}`)).body
    expect(note).toMatchObject({
      status: 'ACCEPTED',
      label: 'Nota de crédito',
      relatedId: order.fiscal.id,
    })
    expect(note.number).toBe('DTE-05-M001P001-000000000000001')
    expect(note.document.resumen).toMatchObject({ totalPagar: 3.5, totalIva: 0.4 })
    // The invoice still stands for the order; the note adjusts it.
    expect((await call('GET', `${c.base}/orders/${order.id}`)).body.fiscal.kind).toBe('sv:03')

    // A consumer invoice can't take a note: that stays a review item.
    const other = await sale(c)
    await processEvents(other.id)
    const bad = await call('POST', `${c.base}/fiscal-documents/${other.fiscal.id}/adjust`, {
      direction: 'credit',
      amountMinor: 100,
      description: 'x',
    })
    expect(bad.status).toBe(422)

    const month = note.document.identificacion.fecEmi.slice(0, 7)
    const res = await app.request(
      `${c.base}/fiscal/exports/ventas-contribuyentes?month=${month}`,
      { headers: { authorization: `Bearer ${SERVICE}` } },
      env,
    )
    const rows = (await res.text())
      .trim()
      .split('\r\n')
      .map((l) => l.split(';'))
    expect(rows.map((r) => r[2])).toEqual(['03', '05'])
    expect(rows[1]?.[15]).toBe('3.50')
  })
})

describe('emailed receipts', () => {
  it('attach the printable PDF and the signed, stamped JSON', async () => {
    const sent: EmailMessage[] = []
    const mailing = createTalaConsumer<Cloudflare.Env>({
      db,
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
    const c = await cafe()
    const customer = (
      await call('POST', `${c.base}/customers`, { name: 'Ada', email: 'ada@example.com' })
    ).body
    const order = (
      await call('POST', `${c.base}/orders`, {
        storeId: c.store.id,
        customerId: customer.id,
        lines: [{ variantId: c.latte.variants[0].id }],
      })
    ).body
    await call('POST', `${c.base}/orders/${order.id}/payments`, {
      method: 'CASH',
      amountMinor: order.totalMinor,
    })
    await call('POST', `${c.base}/orders/${order.id}/complete`, {})
    const rows = await testDb.client.domainEvent.findMany({
      where: { orderId: order.id, processedAt: null },
    })
    await mailing(
      {
        messages: rows.map((r) => ({ body: { eventId: r.id }, attempts: 1, ack() {}, retry() {} })),
      },
      env,
    )
    const mail = sent[0]
    expect(mail?.text).toContain('Sello de recepción')
    const doc = (await call('GET', `${c.base}/orders/${order.id}`)).body.fiscal
    expect(mail?.attachments?.map((a) => a.filename)).toEqual([
      `${doc.externalId}.pdf`,
      `${doc.externalId}.json`,
    ])
    const pdf = mail?.attachments?.[0]?.content as Uint8Array
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-')
    const json = JSON.parse(mail?.attachments?.[1]?.content as string)
    expect(json).toMatchObject({ selloRecibido: doc.stamp, firmaElectronica: expect.any(String) })
  })
})

describe('contingency', () => {
  it('works offline while Hacienda is down, then reports and sends the documents', async () => {
    const c = await cafe()
    down = true
    const order = await sale(c)
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
    expect(doc.status).toBe('CONTINGENCY')
    expect(doc.document.identificacion).toMatchObject({
      tipoModelo: 2,
      tipoOperacion: 2,
      tipoContingencia: 1,
    })

    down = false
    const services = { fiscal: adapter, encryptionKey: KEY }
    await sweepFiscal(testDb, services)
    await sweepFiscal(testDb, services)
    const after = (await call('GET', `${c.base}/fiscal-documents/${doc.id}`)).body
    expect(after.status).toBe('ACCEPTED')
    expect(after.stamp).toHaveLength(40)
    const paths = hacienda.requests.map((r) => r.path)
    expect(paths).toContain('/fesv/contingencia')
    expect(paths).toContain('/fesv/recepcionlote')
  })
})

describe('the test stage', () => {
  it("signs documents to send by hand, and reads Hacienda's pasted answer", async () => {
    const c = await cafe()
    const account = (await call('GET', `${c.base}/fiscal`)).body
    const manual = await call('PUT', `${c.base}/fiscal`, {
      ...account.config,
      transmission: 'manual',
    })
    expect(manual.body.transmission).toBe('manual')
    const order = await sale(c)
    await processEvents(order.id)
    const doc = (await call('GET', `${c.base}/fiscal-documents/${order.fiscal.id}`)).body
    expect(doc.status).toBe('MANUAL')
    expect(await verifyDocument(doc.signed, c.cert.publicKey)).toEqual(doc.document)

    // What someone sends by hand: the body for Hacienda's API.
    const res = await app.request(
      `${c.base}/fiscal-documents/${doc.id}/download?file=${doc.externalId}-transmision.json`,
      { headers: { authorization: `Bearer ${SERVICE}` } },
      env,
    )
    const body = await res.json()
    expect(body).toMatchObject({
      ambiente: '00',
      version: 2,
      tipoDte: '01',
      codigoGeneracion: doc.externalId,
    })
    // They send it themselves (here: to the mock), and paste Hacienda's answer.
    const auth = await hacienda.fetch('https://apitest.dtes.mh.gob.sv/seguridad/auth', {
      method: 'POST',
      body: new URLSearchParams({ user: NIT, pwd: 'api-pw' }).toString(),
    })
    const token = ((await auth.json()) as { body: { token: string } }).body.token
    const answer = await (
      await hacienda.fetch('https://apitest.dtes.mh.gob.sv/fesv/recepciondte', {
        method: 'POST',
        headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json()
    const recorded = await call('POST', `${c.base}/fiscal-documents/${doc.id}/result`, {
      response: JSON.stringify(answer),
    })
    expect(recorded.body).toMatchObject({ status: 'ACCEPTED' })
    expect(recorded.body.stamp).toHaveLength(40)
    const progress = (await call('GET', `${c.base}/fiscal`)).body.testProgress
    expect(progress).toContainEqual({ kind: 'sv:01', label: 'Facturas', required: 90, accepted: 1 })
  })
})
