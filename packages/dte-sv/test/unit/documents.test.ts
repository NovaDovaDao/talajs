import { Ajv } from 'ajv'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import {
  adjustmentNote,
  amountInWords,
  consumerInvoice,
  contingencyEvent,
  controlNumber,
  DocumentError,
  generationCode,
  type Header,
  invalidationEvent,
  lookupUrl,
  makeTestCertificate,
  numberInWords,
  readCertificate,
  type Sale,
  type SaleLine,
  signDocument,
  taxCreditInvoice,
  verifyDocument,
} from '../../src/index.js'
import contingencySchema from '../schemas/contingencia-schema-v4.json' with { type: 'json' }
import ccfV4 from '../schemas/fe-ccf-v4.json' with { type: 'json' }
import feSchema from '../schemas/fe-f-v2.json' with { type: 'json' }
import ncV4 from '../schemas/fe-nc-v4.json' with { type: 'json' }
import ndV4 from '../schemas/fe-nd-v4.json' with { type: 'json' }
import invalidationSchema from '../schemas/invalidacion-schema-v3.json' with { type: 'json' }

// Float-safe `multipleOf` checks: amounts carry up to 8 decimals.
const ajv = new Ajv({ allErrors: true, strict: false, multipleOfPrecision: 6 })
addFormats.default(ajv)
const valid = (schema: object, doc: unknown) => {
  const check = ajv.compile(schema)
  const ok = check(doc)
  return ok ? [] : (check.errors ?? []).map((e) => `${e.instancePath} ${e.message}`)
}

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
const at = new Date('2026-12-03T15:30:00Z') // 09:30 in San Salvador
const header = (type: string, n = 1): Header => ({
  ambiente: '00',
  numeroControl: controlNumber(type, pos, n),
  codigoGeneracion: generationCode(),
  issuedAt: at,
})
// Three $1.00 coffees with IVA inside (tax 35 shared 12/12/11) and a $2.50 exempt item.
const sale: Sale = {
  issuer,
  pointOfSale: pos,
  lines: [
    {
      description: 'Coffee',
      quantity: 2,
      grossMinor: 200,
      taxMinor: 24,
      taxRateBps: 1300,
      itemType: 1,
      unit: 59,
    },
    {
      description: 'Latte (Oat)',
      quantity: 1,
      grossMinor: 100,
      taxMinor: 11,
      taxRateBps: 1300,
      itemType: 1,
      unit: 59,
    },
    {
      description: 'Book',
      quantity: 1,
      grossMinor: 250,
      taxMinor: 0,
      taxRateBps: 0,
      itemType: 1,
      unit: 59,
    },
  ],
  payments: [
    { code: '01', amountMinor: 300 },
    { code: '02', amountMinor: 250, reference: '4242' },
  ],
}

describe('control numbers and codes', () => {
  it('builds the 31-character control number', () => {
    expect(controlNumber('01', pos, 42)).toBe('DTE-01-M001P001-000000000000042')
    expect(() => controlNumber('01', { ...pos, codEstable: '0001' }, 1)).toThrow(DocumentError)
    expect(() => controlNumber('01', { ...pos, codPuntoVenta: 'X001' }, 1)).toThrow(DocumentError)
  })

  it('makes upper-case UUID v4 generation codes and the public lookup link', () => {
    const code = generationCode()
    expect(code).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/)
    expect(lookupUrl('01', code, at)).toBe(
      `https://admin.factura.gob.sv/consultaPublica?ambiente=01&codGen=${code}&fechaEmi=2026-12-03`,
    )
    // 23:30 on the 2nd in San Salvador is already the 3rd in UTC.
    expect(lookupUrl('00', code, new Date('2026-12-03T05:30:00Z'))).toContain('fechaEmi=2026-12-02')
  })
})

describe('amounts in words', () => {
  it.each([
    [0, 'CERO'],
    [1, 'UNO'],
    [16, 'DIECISÉIS'],
    [21, 'VEINTIUNO'],
    [45, 'CUARENTA Y CINCO'],
    [100, 'CIEN'],
    [101, 'CIENTO UNO'],
    [1000, 'MIL'],
    [2260, 'DOS MIL DOSCIENTOS SESENTA'],
    [21000, 'VEINTIÚN MIL'],
    [1_000_000, 'UN MILLÓN'],
    [2_500_001, 'DOS MILLONES QUINIENTOS MIL UNO'],
  ])('%i → %s', (n, words) => expect(numberInWords(n)).toBe(words))

  it('writes dollars and cents', () => {
    expect(amountInWords(660)).toBe('SEIS DÓLARES CON 60/100')
    expect(amountInWords(100)).toBe('UN DÓLAR CON 00/100')
    expect(amountInWords(2105)).toBe('VEINTIÚN DÓLARES CON 05/100')
    expect(amountInWords(100_000_000)).toBe('UN MILLÓN DE DÓLARES CON 00/100')
  })
})

describe('consumer invoice (01)', () => {
  it("matches Hacienda's schema, with IVA inside the prices and per line", () => {
    const doc = consumerInvoice(header('01'), sale)
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.identificacion).toMatchObject({
      version: 2,
      tipoDte: '01',
      tipoModelo: 1,
      tipoOperacion: 1,
      fecEmi: '2026-12-03',
      horEmi: '09:30:00',
    })
    expect(doc.receptor).toBeNull() // consumers are never asked
    expect(doc.cuerpoDocumento[0]).toMatchObject({
      cantidad: 2,
      precioUni: 1,
      ventaGravada: 2,
      ivaItem: 0.24,
      tributos: null,
    })
    expect(doc.cuerpoDocumento[2]).toMatchObject({ ventaExenta: 2.5, ventaGravada: 0, ivaItem: 0 })
    expect(doc.resumen).toMatchObject({
      totalGravada: 3,
      totalExenta: 2.5,
      subTotal: 5.5,
      totalIva: 0.35,
      totalPagar: 5.5,
      totalLetras: 'CINCO DÓLARES CON 50/100',
      tributos: null,
    })
    expect(doc.resumen.pagos).toEqual([
      { codigo: '01', montoPago: 3, referencia: null, plazo: null, periodo: null },
      { codigo: '02', montoPago: 2.5, referencia: '4242', plazo: null, periodo: null },
    ])
  })

  it('keeps 8 decimals on lines when a price does not divide evenly', () => {
    const doc = consumerInvoice(header('01'), {
      ...sale,
      lines: [
        {
          description: 'Pastry',
          quantity: 3,
          grossMinor: 100,
          taxMinor: 12,
          taxRateBps: 1300,
          itemType: 1,
          unit: 59,
        },
      ],
      payments: [{ code: '01', amountMinor: 100 }],
    })
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.cuerpoDocumento[0]?.precioUni).toBe(0.33333333)
    expect(doc.resumen.totalPagar).toBe(1)
  })

  it('names a consumer only with what they chose to give', () => {
    const doc = consumerInvoice(header('01'), sale, { correo: 'ana@example.com' })
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.receptor).toMatchObject({
      correo: 'ana@example.com',
      numDocumento: null,
      nombre: null,
    })
  })

  it('marks documents issued in contingency', () => {
    const doc = consumerInvoice({ ...header('01'), contingency: { type: 1, reason: null } }, sale)
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.identificacion).toMatchObject({
      tipoModelo: 2,
      tipoOperacion: 2,
      tipoContingencia: 1,
    })
    expect(() =>
      consumerInvoice({ ...header('01'), contingency: { type: 5, reason: ' ' } }, sale),
    ).toThrow(/reason/)
  })

  it('refuses rates other than IVA and payments that do not add up', () => {
    const line = sale.lines[0]
    if (!line) throw new Error()
    expect(() =>
      consumerInvoice(header('01'), { ...sale, lines: [{ ...line, taxRateBps: 825 }] }),
    ).toThrow(/8.25% tax rate/)
    expect(() =>
      consumerInvoice(header('01'), { ...sale, payments: [{ code: '01', amountMinor: 100 }] }),
    ).toThrow(/add up/)
  })
})

describe('tax-credit invoice (03)', () => {
  const buyer = {
    nit: '06140101001010',
    nrc: '7654321',
    nombre: 'EMPRESA COMPRADORA, S.A.',
    nombreComercial: null,
    codActividad: '62010',
    descActividad: 'Programación informática',
    direccion: { departamento: '06', municipio: '23', distrito: '14', complemento: 'Col. Escalón' },
    telefono: '22224444',
    correo: 'compras@empresa.test',
  }

  it("matches Hacienda's schema, with net prices and IVA in the summary", () => {
    const doc = taxCreditInvoice(header('03'), sale, buyer)
    expect(valid(ccfV4, doc)).toEqual([])
    expect(doc.identificacion).toMatchObject({ version: 4, tipoDte: '03' })
    expect(doc.cuerpoDocumento[0]).toMatchObject({
      precioUni: 0.88,
      ventaGravada: 1.76,
      tributos: ['20'],
    })
    expect(doc.cuerpoDocumento[2]).toMatchObject({ ventaExenta: 2.5, tributos: null })
    expect(doc.resumen).toMatchObject({
      totalGravada: 2.65,
      subTotal: 5.15,
      tributos: [{ codigo: '20', descripcion: 'Impuesto al Valor Agregado 13%', valor: 0.35 }],
      montoTotalOperacion: 5.5,
      totalPagar: 5.5,
    })
    // Hacienda checks IVA against 13% of the taxed sales within a cent.
    expect(Math.abs(doc.resumen.totalGravada * 0.13 - 0.35)).toBeLessThanOrEqual(0.01)
  })
})

describe('discounts', () => {
  // A free espresso ($2.00, a promotion) and a $3.00 croissant, IVA inside: tax only on $3.00.
  const discounted: Sale = {
    ...sale,
    lines: [
      {
        description: 'Espresso',
        quantity: 1,
        grossMinor: 0,
        discountMinor: 200,
        taxMinor: 0,
        taxRateBps: 1300,
        itemType: 1,
        unit: 59,
      },
      {
        description: 'Croissant',
        quantity: 1,
        grossMinor: 300,
        taxMinor: 35,
        taxRateBps: 1300,
        itemType: 1,
        unit: 59,
      },
    ],
    payments: [{ code: '01', amountMinor: 300 }],
  }

  it('shows the price before the discount and the discount per line (01)', () => {
    const doc = consumerInvoice(header('01'), discounted)
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.cuerpoDocumento[0]).toMatchObject({
      precioUni: 2,
      montoDescu: 2,
      ventaGravada: 0,
      ivaItem: 0,
    })
    expect(doc.cuerpoDocumento[1]).toMatchObject({ precioUni: 3, montoDescu: 0, ventaGravada: 3 })
    expect(doc.resumen).toMatchObject({
      totalGravada: 3,
      totalDescu: 2,
      descuGravada: 0,
      subTotal: 3,
      totalIva: 0.35,
      totalPagar: 3,
    })
  })

  it('takes IVA out of the price and the discount alike (03)', () => {
    const doc = taxCreditInvoice(header('03'), discounted, {
      nit: '06140101001010',
      nrc: '7654321',
      nombre: 'EMPRESA COMPRADORA, S.A.',
      nombreComercial: null,
      codActividad: '62010',
      descActividad: 'Programación informática',
      direccion: { departamento: '06', municipio: '23', distrito: '14', complemento: 'Centro' },
      telefono: null,
      correo: null,
    })
    expect(valid(ccfV4, doc)).toEqual([])
    const [espresso] = doc.cuerpoDocumento
    expect(espresso?.precioUni).toBeCloseTo(2 / 1.13, 8)
    expect(espresso?.ventaGravada).toBe(0)
    expect(espresso?.montoDescu).toBe(espresso?.precioUni)
    expect(doc.resumen).toMatchObject({ totalGravada: 2.65, totalPagar: 3 })
    expect(doc.resumen.totalDescu).toBeCloseTo(1.77, 2)
  })

  it('splits a partial discount the same way', () => {
    // Two coffees at $1.00, one free: $1.00 paid.
    const doc = consumerInvoice(header('01'), {
      ...sale,
      lines: [
        { ...(sale.lines[0] as SaleLine), grossMinor: 100, discountMinor: 100, taxMinor: 12 },
      ],
      payments: [{ code: '01', amountMinor: 100 }],
    })
    expect(valid(feSchema, doc)).toEqual([])
    expect(doc.cuerpoDocumento[0]).toMatchObject({
      cantidad: 2,
      precioUni: 1,
      montoDescu: 1,
      ventaGravada: 1,
    })
  })
})

describe('credit and debit notes (05, 06)', () => {
  const buyer = {
    nit: '06140101001010',
    nrc: '7654321',
    nombre: 'EMPRESA COMPRADORA, S.A.',
    nombreComercial: null,
    codActividad: '62010',
    descActividad: 'Programación informática',
    direccion: { departamento: '06', municipio: '23', distrito: '14', complemento: 'Col. Escalón' },
    telefono: null,
    correo: null,
  }
  const related = { tipoDte: '03', codigoGeneracion: generationCode(), issuedAt: at }
  const refund: Sale = {
    issuer,
    pointOfSale: pos,
    lines: [
      {
        description: 'Devolución parcial',
        quantity: 1,
        grossMinor: 113,
        taxMinor: 13,
        taxRateBps: 1300,
        itemType: 1,
        unit: 59,
      },
    ],
    payments: [],
  }

  it("match Hacienda's schemas and point at the invoice", () => {
    const nc = adjustmentNote('05', header('05'), refund, buyer, related)
    expect(valid(ncV4, nc)).toEqual([])
    expect(nc.documentoRelacionado).toEqual([
      {
        tipoDocumento: '03',
        tipoGeneracion: 2,
        numeroDocumento: related.codigoGeneracion,
        fechaEmision: '2026-12-03',
      },
    ])
    expect(nc.cuerpoDocumento[0]).toMatchObject({
      numeroDocumento: related.codigoGeneracion,
      ventaGravada: 1,
      totalIva: 0.13,
    })
    expect(nc.resumen).toMatchObject({ totalGravada: 1, totalIva: 0.13, totalPagar: 1.13 })
    const nd = adjustmentNote('06', header('06'), refund, buyer, related)
    expect(valid(ndV4, nd)).toEqual([])
    expect(nd.identificacion).toMatchObject({ tipoDte: '06', version: 4 })
  })
})

describe('events', () => {
  const responsible = { nombre: 'Ana Pérez', tipoDocumento: '13', numDocumento: '012345678' }

  it('invalidation (v3): rescinded, and replaced by another document', () => {
    const original = {
      tipoDte: '01',
      codigoGeneracion: generationCode(),
      selloRecibido: '2026A1B2C3D4E5F60718293A4B5C6D7E8F9A0B1C',
      numeroControl: controlNumber('01', pos, 7),
      issuedAt: at,
    }
    const rescind = invalidationEvent({
      ambiente: '00',
      codigoGeneracion: generationCode(),
      at,
      issuer,
      pointOfSale: pos,
      original,
      reason: 2,
      responsible,
    })
    expect(valid(invalidationSchema, rescind)).toEqual([])
    expect(rescind.documento.codigoGeneracionR).toBeNull()

    expect(() =>
      invalidationEvent({
        ambiente: '00',
        codigoGeneracion: generationCode(),
        at,
        issuer,
        pointOfSale: pos,
        original,
        reason: 1,
        responsible,
      }),
    ).toThrow(/replacement/)
    const replacement = generationCode()
    const fix = invalidationEvent({
      ambiente: '00',
      codigoGeneracion: generationCode(),
      at,
      issuer,
      pointOfSale: pos,
      original,
      reason: 1,
      replacementCode: replacement,
      note: 'Wrong customer',
      responsible,
    })
    expect(valid(invalidationSchema, fix)).toEqual([])
    expect(fix.documento.codigoGeneracionR).toBe(replacement)
  })

  it('contingency (v4)', () => {
    const event = contingencyEvent({
      ambiente: '00',
      codigoGeneracion: generationCode(),
      at,
      issuer,
      pointOfSale: pos,
      responsible,
      documents: [{ tipoDte: '01', codigoGeneracion: generationCode() }],
      from: new Date('2026-12-03T14:00:00Z'),
      to: new Date('2026-12-03T15:00:00Z'),
      type: 1,
      reason: null,
    })
    expect(valid(contingencySchema, event)).toEqual([])
    expect(event.motivo).toMatchObject({
      hInicio: '08:00:00',
      hFin: '09:00:00',
      tipoContingencia: 1,
    })
  })
})

describe('certificate and signature', () => {
  it('reads a certificate, checks its password, and signs as RS512 JWS', async () => {
    const { xml, publicKey } = await makeTestCertificate(issuer.nit, 's3cret')
    await expect(readCertificate(xml, 'wrong')).rejects.toThrow(/password is wrong/)
    await expect(readCertificate('<nope/>', 's3cret')).rejects.toThrow(/isn't a Hacienda/)
    const cert = await readCertificate(xml, 's3cret')
    expect(cert.nit).toBe(issuer.nit)

    const doc = consumerInvoice(header('01'), sale)
    const jws = await signDocument(doc, cert.privateKey)
    const [h] = jws.split('.')
    expect(JSON.parse(Buffer.from(h ?? '', 'base64url').toString())).toEqual({ alg: 'RS512' })
    expect(await verifyDocument(jws, publicKey)).toEqual(doc)
    expect(await verifyDocument(jws, cert.publicKey as CryptoKey)).toEqual(doc)
    const tampered = `${jws.slice(0, -4)}AAAA`
    expect(await verifyDocument(tampered, publicKey)).toBeNull()
  })
})
