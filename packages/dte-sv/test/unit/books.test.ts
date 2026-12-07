import type { StoredDocument } from '@talajs/api'
import { describe, expect, it } from 'vitest'
import { consumerSales, taxpayerSales, voidedDocuments, windows1252 } from '../../src/books.js'
import {
  consumerInvoice,
  controlNumber,
  generationCode,
  invalidationEvent,
  type Sale,
  taxCreditInvoice,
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
const buyer = {
  nit: '06140101001010',
  nrc: '7654321',
  nombre: 'EMPRESA; COMPRADORA, S.A.',
  nombreComercial: null,
  codActividad: '62010',
  descActividad: 'Programación',
  direccion: { departamento: '06', municipio: '23', distrito: '14', complemento: 'Escalón' },
  telefono: null,
  correo: null,
}
const renta = { tipoOperacion: '1', tipoIngreso: '3' }
const sale = (grossMinor: number, taxMinor: number, taxRateBps = 1300): Sale => ({
  issuer,
  pointOfSale: pos,
  lines: [
    { description: 'Café', quantity: 1, grossMinor, taxMinor, taxRateBps, itemType: 1, unit: 59 },
  ],
  payments: [{ code: '01', amountMinor: grossMinor }],
})

let n = 0
function stored(
  kind: string,
  document: unknown,
  status = 'ACCEPTED',
  stamp = 'S'.repeat(40),
): StoredDocument {
  n++
  return {
    id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`,
    kind,
    number: null,
    externalId: (document as { identificacion: { codigoGeneracion: string } }).identificacion
      .codigoGeneracion,
    status,
    stamp,
    document,
    signed: 'jws',
    meta: {},
    issuedAt: new Date(),
    acceptedAt: new Date(),
  }
}
// San Salvador is UTC−6: 15:00Z is 09:00 local.
const at = (day: string, hour = 15) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
const factura = (day: string, seq: number, gross: number, tax: number, hour = 15, rate = 1300) =>
  consumerInvoice(
    {
      ambiente: '00',
      numeroControl: controlNumber('01', pos, seq),
      codigoGeneracion: generationCode(),
      issuedAt: at(day, hour),
    },
    sale(gross, tax, rate),
  )

// December 2026: two invoice days (one with an exempt sale), a tax-credit invoice, an invoice
// that was later invalidated, and things from other months that must stay out.
const d1a = factura('2026-12-01', 1, 300, 35, 15)
const d1b = factura('2026-12-01', 2, 250, 0, 20, 0) // exempt
const d2 = factura('2026-12-02', 3, 1000, 115)
const voided = factura('2026-12-02', 4, 500, 58, 18)
const november = factura('2026-11-30', 9, 999, 115)
const ccf = taxCreditInvoice(
  {
    ambiente: '00',
    numeroControl: controlNumber('03', pos, 1),
    codigoGeneracion: generationCode(),
    issuedAt: at('2026-12-03'),
  },
  sale(1130, 130),
  buyer,
)
const invalidation = invalidationEvent({
  ambiente: '00',
  codigoGeneracion: generationCode(),
  at: at('2026-12-04'),
  issuer,
  pointOfSale: pos,
  original: {
    tipoDte: '01',
    codigoGeneracion: voided.identificacion.codigoGeneracion,
    selloRecibido: 'V'.repeat(40),
    numeroControl: voided.identificacion.numeroControl,
    issuedAt: at('2026-12-02', 18),
  },
  reason: 2,
  responsible: { nombre: 'Ana', tipoDocumento: '13', numDocumento: '012345678' },
})
const docs = [
  stored('sv:01', d2),
  stored('sv:01', d1b),
  stored('sv:01', d1a),
  stored('sv:01', voided, 'VOIDED', 'V'.repeat(40)),
  stored('sv:01', november),
  stored('sv:03', ccf, 'ACCEPTED', 'C'.repeat(40)),
  stored('sv:invalidation', invalidation),
]

describe('F-07 annexes', () => {
  it('annex 1: one line per tax-credit invoice, buyer by NRC, numbers without dashes', () => {
    const csv = taxpayerSales(docs, '2026-12', renta)
    expect(csv.split('\r\n')).toEqual([
      [
        '03/12/2026',
        '4',
        '03',
        'DTE03M001P001000000000000001',
        'C'.repeat(40),
        ccf.identificacion.codigoGeneracion.replace(/-/g, ''),
        '',
        '7654321',
        'EMPRESA COMPRADORA, S.A.',
        '0.00',
        '0.00',
        '10.00',
        '1.30',
        '0.00',
        '0.00',
        '11.30',
        '',
        '1',
        '3',
        '1',
      ].join(';'),
      '',
    ])
  })

  it('annex 2: one line per day, first and last generation codes, voided ones left out', () => {
    const csv = consumerSales(docs, '2026-12', renta)
    const [day1, day2, end] = csv.split('\r\n')
    expect(end).toBe('')
    expect(day1?.split(';')).toEqual([
      '01/12/2026',
      '4',
      '01',
      'N/A',
      'N/A',
      'N/A',
      'N/A',
      d1a.identificacion.codigoGeneracion,
      d1b.identificacion.codigoGeneracion,
      '',
      '2.50',
      '0.00',
      '0.00',
      '3.00',
      '0.00',
      '0.00',
      '0.00',
      '0.00',
      '0.00',
      '5.50',
      '1',
      '3',
      '2',
    ])
    expect(day2?.split(';').slice(0, 1)).toEqual(['02/12/2026'])
    expect(day2?.split(';')[7]).toBe(d2.identificacion.codigoGeneracion)
    expect(day2?.split(';')[8]).toBe(d2.identificacion.codigoGeneracion) // the voided one isn't counted
    expect(day2?.split(';')[19]).toBe('10.00')
  })

  it("voided documents: the month's invalidations, detail type D", () => {
    expect(voidedDocuments(docs, '2026-12')).toBe(
      `${[
        voided.identificacion.numeroControl,
        '4',
        '0',
        '0',
        '01',
        'D',
        'V'.repeat(40),
        '0',
        '0',
        voided.identificacion.codigoGeneracion,
      ].join(';')}\r\n`,
    )
    expect(voidedDocuments(docs, '2026-11')).toBe('')
  })

  it('writes Windows-1252', () => {
    expect([...windows1252('Café €')]).toEqual([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80])
    expect([...windows1252('😀')]).toEqual([0x3f])
  })
})
