import { describe, expect, it } from 'vitest'
import {
  consumerInvoice,
  controlNumber,
  generationCode,
  HaciendaError,
  HaciendaUnreachable,
  haciendaClient,
  invalidationEvent,
  makeTestCertificate,
  mockHacienda,
  readCertificate,
  signDocument,
} from '../../src/index.js'

const pos = {
  tipoEstablecimiento: '02',
  codEstable: 'M001',
  codPuntoVenta: 'P001',
  codEstableMH: 'M001',
  codPuntoVentaMH: 'P001',
}
const issuer = {
  nit: '06142803901121',
  nrc: '1234567',
  nombre: 'CAFÉ DE PRUEBA',
  nombreComercial: null,
  codActividad: '56101',
  descActividad: 'Restaurantes',
  direccion: { departamento: '06', municipio: '23', distrito: '14', complemento: 'Centro' },
  telefono: '22223333',
  correo: 'hola@cafe.test',
}

async function signedInvoice() {
  const { xml } = await makeTestCertificate(issuer.nit, 'pw')
  const cert = await readCertificate(xml, 'pw')
  const doc = consumerInvoice(
    {
      ambiente: '00',
      numeroControl: controlNumber('01', pos, 1),
      codigoGeneracion: generationCode(),
      issuedAt: new Date(),
    },
    {
      issuer,
      pointOfSale: pos,
      lines: [
        {
          description: 'Coffee',
          quantity: 1,
          grossMinor: 200,
          taxMinor: 23,
          taxRateBps: 1300,
          itemType: 1,
          unit: 59,
        },
      ],
      payments: [{ code: '01', amountMinor: 200 }],
    },
  )
  return {
    cert,
    doc,
    send: {
      tipoDte: '01',
      version: 2,
      codigoGeneracion: doc.identificacion.codigoGeneracion,
      signed: await signDocument(doc, cert.privateKey),
    },
  }
}

const credentials = { nit: issuer.nit, password: 'api-pw' }

describe('Hacienda client', () => {
  it('signs in once, sends, and gets a stamp', async () => {
    const mock = mockHacienda({ password: 'api-pw' })
    const client = haciendaClient({ ambiente: '00', credentials, fetch: mock.fetch })
    const { send } = await signedInvoice()
    const r = await client.submit(send)
    expect(r).toMatchObject({ status: 'accepted', codigoGeneracion: send.codigoGeneracion })
    expect(r.status === 'accepted' && r.stamp).toHaveLength(40)
    await client.submit({ ...(await signedInvoice()).send })
    expect(mock.requests.filter((q) => q.path === '/seguridad/auth')).toHaveLength(1)
    expect(mock.requests[1]?.body).toMatchObject({ ambiente: '00', tipoDte: '01', version: 2 })
  })

  it('refuses wrong credentials as a Hacienda error, not an outage', async () => {
    const mock = mockHacienda({ password: 'right' })
    const client = haciendaClient({ ambiente: '00', credentials, fetch: mock.fetch })
    await expect(client.checkCredentials()).rejects.toBeInstanceOf(HaciendaError)
  })

  it('returns rejections with their reasons', async () => {
    const mock = mockHacienda({ reject: () => 'receptor.nit NIT CONTRIBUYENTE NO EXISTE' })
    const client = haciendaClient({ ambiente: '00', credentials, fetch: mock.fetch })
    const r = await client.submit((await signedInvoice()).send)
    expect(r).toMatchObject({
      status: 'rejected',
      observations: ['receptor.nit NIT CONTRIBUYENTE NO EXISTE'],
    })
  })

  it('follows the retry policy, then gives up so the business goes into contingency', async () => {
    let down = true
    const mock = mockHacienda({ down: () => down })
    const client = haciendaClient({ ambiente: '00', credentials, fetch: mock.fetch })
    const { send } = await signedInvoice()
    await expect(client.submit(send)).rejects.toBeInstanceOf(HaciendaUnreachable)
    down = false
    expect((await client.submit(send)).status).toBe('accepted')
  })

  it('asks before resending, so an answer lost on the way back is not sent twice', async () => {
    const mock = mockHacienda()
    let dropNext = true
    // Hacienda gets the document, but the answer never comes back.
    const lossy: typeof fetch = async (input, init) => {
      const res = await mock.fetch(input, init)
      if (dropNext && String(input).endsWith('/fesv/recepciondte')) {
        dropNext = false
        throw new TypeError('connection reset')
      }
      return res
    }
    const client = haciendaClient({ ambiente: '00', credentials, fetch: lossy })
    const { send } = await signedInvoice()
    expect((await client.submit(send)).status).toBe('accepted')
    expect(mock.requests.filter((q) => q.path === '/fesv/recepciondte')).toHaveLength(1)
    expect(mock.requests.some((q) => q.path === '/fesv/recepcion/consultadte')).toBe(true)
  })

  it('times out after the configured wait', async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      )
    const client = haciendaClient({ ambiente: '00', credentials, fetch: hang, timeoutMs: 20 })
    await expect(client.checkCredentials()).rejects.toBeInstanceOf(HaciendaUnreachable)
  })

  it('sends batches and invalidations', async () => {
    const mock = mockHacienda()
    const client = haciendaClient({ ambiente: '00', credentials, fetch: mock.fetch })
    const a = await signedInvoice()
    const b = await signedInvoice()
    const code = await client.sendBatch([a.send.signed, b.send.signed])
    const results = await client.batchResult(code)
    expect(results?.map((r) => r.status)).toEqual(['accepted', 'accepted'])

    const stamp = results?.[0]?.status === 'accepted' ? results[0].stamp : ''
    const event = invalidationEvent({
      ambiente: '00',
      codigoGeneracion: generationCode(),
      at: new Date(),
      issuer,
      pointOfSale: pos,
      original: {
        tipoDte: '01',
        codigoGeneracion: a.send.codigoGeneracion,
        selloRecibido: stamp,
        numeroControl: a.doc.identificacion.numeroControl,
        issuedAt: new Date(),
      },
      reason: 2,
      responsible: { nombre: 'Ana', tipoDocumento: '13', numDocumento: '012345678' },
    })
    const voided = await client.invalidate(await signDocument(event, a.cert.privateKey))
    expect(voided.status).toBe('accepted')
    expect(mock.documents.get(a.send.codigoGeneracion)?.invalidated).toBe(true)
  })
})
