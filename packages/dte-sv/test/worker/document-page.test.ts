import { env } from 'cloudflare:workers'
import { createTalaApp, sweepFiscal } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { describe, expect, it } from 'vitest'
import { dteSv, makeTestCertificate, mockHacienda } from '../../src/index.js'

/**
 * The page where a customer downloads the document, with Hacienda's documents (openspec:
 * customer-document-page). Titles start with the scenario's identifier. Hacienda is the mock; every
 * business, person and number is made up.
 */

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const NIT = '06142803901121'
const ISSUER = 'CAFÉ DE PRUEBA, S.A. DE C.V.'
const BUYER = {
  taxId: '06140101001010',
  registration: '7654321',
  legalName: 'EMPRESA COMPRADORA, S.A.',
  tradeName: 'Compradora Inventada',
  activityCode: '62010',
  activity: 'Programación informática',
  email: 'compras@empresa.test',
  phone: '22334455',
}
const STREET = 'Calle Inventada 456'
const ITEM = 'Café de olla grande'

const hacienda = mockHacienda({ password: 'api-pw' })
const fiscal = dteSv({ fetch: hacienda.fetch })
const db = (e: Cloudflare.Env) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' })
const testDb = db(env)
const app = createTalaApp<Cloudflare.Env>({
  db,
  auth: serviceToken({ token: SERVICE }),
  fiscal,
  encryptionKey: KEY,
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(
    path,
    {
      method,
      headers: { authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

/** As the customer's phone: no credentials. */
async function visit(url: string) {
  const res = await app.request(
    url,
    { headers: { 'cf-connecting-ip': `2001:db8::${crypto.randomUUID().slice(0, 4)}` } },
    env,
  )
  const bytes = new Uint8Array(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, text: new TextDecoder().decode(bytes) }
}

const address = { departamento: '06', municipio: '23', distrito: '14' }

/** A made-up café, connected to Hacienda's test environment, and a business that buys there. */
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
    issuer: {
      nit: NIT,
      nrc: '1234567',
      nombre: ISSUER,
      nombreComercial: 'Café de Prueba',
      codActividad: '56101',
      descActividad: 'Restaurantes',
      direccion: { ...address, complemento: 'Calle Inventada 123' },
      telefono: '22223333',
      correo: 'hola@cafe.test',
    },
    responsible: { nombre: 'Ana Pérez', tipoDocumento: '13', numDocumento: '012345678' },
    apiPassword: 'api-pw',
    certificate: cert.xml,
    certificatePassword: 'cert-pw',
  })
  expect(setup.status, JSON.stringify(setup.body)).toBe(200)
  await call('PATCH', `${base}/stores/${store.id}`, {
    fiscal: { codEstable: 'M001', codEstableMH: 'M001', codPuntoVenta: 'P001' },
  })
  const tax = (await call('POST', `${base}/tax-rates`, { name: 'IVA', rateBps: 1300 })).body
  const business = (
    await call('POST', `${base}/tax-profiles`, { ...BUYER, address: { ...address, line: STREET } })
  ).body
  return { base, store, tax, business }
}
type Cafe = Awaited<ReturnType<typeof cafe>>

async function sell(c: Cafe, { business = false } = {}) {
  const order = (
    await call('POST', `${c.base}/orders`, {
      storeId: c.store.id,
      lines: [{ name: ITEM, unitPriceMinor: 123_456, taxRateId: c.tax.id }],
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
  return done.body
}

/** The stamp comes in the background, after the sale. */
async function stamped(c: Cafe, sold: { id: string }) {
  await sweepFiscal(testDb, { fiscal, encryptionKey: KEY })
  const order = (await call('GET', `${c.base}/orders/${sold.id}`)).body
  expect(order.fiscal.status, order.fiscal.lastError).toBe('ACCEPTED')
  return order
}

describe('the customer downloads a document of Hacienda', () => {
  it('F1 gives the stored document with its signature and stamp, and its PDF', async () => {
    const c = await cafe()
    for (const business of [false, true]) {
      const order = await stamped(c, await sell(c, { business }))
      const stored = await testDb.client.fiscalDocument.findUniqueOrThrow({
        where: { id: order.fiscal.id },
      })
      const code = stored.externalId
      expect(stored.signed).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/)

      const json = await visit(`${order.documentPage.url}/json`)
      expect(json.status).toBe(200)
      expect(JSON.parse(json.text)).toEqual({
        ...(stored.document as object),
        firmaElectronica: stored.signed,
        selloRecibido: stored.stamp,
      })
      expect(json.headers.get('content-disposition')).toBe(`attachment; filename="${code}.json"`)

      const pdf = await visit(`${order.documentPage.url}/pdf`)
      expect(pdf.status).toBe(200)
      expect(pdf.headers.get('content-type')).toBe('application/pdf')
      expect(pdf.text.slice(0, 5)).toBe('%PDF-')
      expect(pdf.headers.get('content-disposition')).toBe(`attachment; filename="${code}.pdf"`)
    }
  })

  it('R4 gives the receipt what Hacienda requires, before and after the stamp', async () => {
    const c = await cafe()
    const sold = await sell(c)
    const { issuedAt, number, externalId } = sold.fiscal
    const local = new Date(Date.parse(issuedAt) - 6 * 3_600_000).toISOString()
    const lines = (stamp: string, model = 'Previo', transmission = 'Normal') => [
      { label: 'Emisor', value: ISSUER },
      { label: 'NIT del emisor', value: NIT },
      { label: 'Número de control', value: number },
      { label: 'Código de generación', value: externalId },
      { label: 'Sello de recepción', value: stamp },
      { label: 'Modelo de facturación', value: model },
      { label: 'Tipo de transmisión', value: transmission },
      { label: 'Fecha y hora', value: `${local.slice(0, 10)} ${local.slice(11, 19)}` },
    ]
    expect(sold.fiscal.receipt).toEqual(lines('Pendiente'))
    expect(sold.documentPage.language).toBe('es')

    const order = await stamped(c, sold)
    expect(order.fiscal.receipt).toEqual(lines(order.fiscal.stamp))
    expect((await visit(order.documentPage.url)).text).toContain(order.fiscal.stamp)
  })

  it('R4 says when a document was issued in contingency', async () => {
    const c = await cafe()
    const sold = await sell(c)
    await call('POST', `${c.base}/fiscal/outage`, { minutes: 10 })
    await call('POST', `${c.base}/fiscal/sweep`, {})
    const order = (await call('GET', `${c.base}/orders/${sold.id}`)).body
    expect(order.fiscal.status).toBe('CONTINGENCY')
    expect(order.fiscal.receipt).toEqual(
      expect.arrayContaining([
        { label: 'Sello de recepción', value: 'Pendiente (contingencia)' },
        { label: 'Modelo de facturación', value: 'Diferido' },
        { label: 'Tipo de transmisión', value: 'Contingencia' },
      ]),
    )
  })

  it('S5 shows the stamp of an invalidated document', async () => {
    const c = await cafe()
    const order = await stamped(c, await sell(c))
    const done = await call('POST', `${c.base}/fiscal-documents/${order.fiscal.id}/invalidate`, {})
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    const page = await visit(order.documentPage.url)
    expect(page.text).toContain('Este documento fue invalidado.')
    expect(page.text).toContain(order.fiscal.stamp)
    expect(page.text).not.toContain('Pendiente')
    expect((await visit(`${order.documentPage.url}/pdf`)).status).toBe(200)
  })

  it("V1 shows nothing of a comprobante's buyer, items or amounts", async () => {
    const c = await cafe()
    const sold = await sell(c, { business: true })
    const order = await stamped(c, sold)
    expect(order.fiscal.kind).toBe('sv:03')
    const stored = JSON.stringify(
      (await testDb.client.fiscalDocument.findUniqueOrThrow({ where: { id: order.fiscal.id } }))
        .document,
    )
    const secrets = [...Object.values(BUYER), STREET, ITEM]
    for (const secret of secrets) expect(stored).toContain(secret)
    for (const lang of ['es', 'en']) {
      const { status, text } = await visit(`${order.documentPage.url}?lang=${lang}`)
      expect(status).toBe(200)
      expect(text).toContain('Comprobante de crédito fiscal')
      expect(text).toContain('CAFÉ DE PRUEBA, S.A. DE C.V.')
      // With tax, without it, and the tax; with and without separators.
      const amounts = ['1234.56', '1,234.56', '123456', '1092.53', '1,092.53', '142.03']
      for (const secret of [...secrets, ...amounts]) expect(text).not.toContain(secret)
    }
  })
})
