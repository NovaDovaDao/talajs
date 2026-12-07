import { writeFileSync } from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import {
  controlNumber,
  generationCode,
  lookupUrl,
  representation,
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
  nombre: 'CAFÉ DE PRUEBA, S.A. DE C.V.',
  nombreComercial: 'Corner Café',
  codActividad: '56101',
  descActividad: 'Restaurantes',
  direccion: {
    departamento: '06',
    municipio: '23',
    distrito: '14',
    complemento: 'Calle La Mascota 123, San Salvador',
  },
  telefono: '22223333',
  correo: 'hola@cafe.test',
}
const buyer = {
  nit: '06140101001010',
  nrc: '7654321',
  nombre: 'EMPRESA COMPRADORA, S.A. DE C.V.',
  nombreComercial: null,
  codActividad: '62010',
  descActividad: 'Programación informática',
  direccion: {
    departamento: '06',
    municipio: '23',
    distrito: '14',
    complemento: 'Col. Escalón, Calle 3 #45',
  },
  telefono: null,
  correo: 'compras@empresa.test',
}

describe('representación gráfica', () => {
  it('renders a one-page PDF with the document', async () => {
    const at = new Date('2026-12-07T15:30:00Z')
    const code = generationCode()
    const doc = taxCreditInvoice(
      {
        ambiente: '00',
        numeroControl: controlNumber('03', pos, 12),
        codigoGeneracion: code,
        issuedAt: at,
      },
      {
        issuer,
        pointOfSale: pos,
        lines: [
          {
            description: 'Latte 16 oz (Oat, Extra shot)',
            quantity: 2,
            grossMinor: 1100,
            taxMinor: 127,
            taxRateBps: 1300,
            itemType: 1,
            unit: 59,
          },
          {
            description: 'Croissant',
            quantity: 1,
            grossMinor: 350,
            taxMinor: 40,
            taxRateBps: 1300,
            itemType: 1,
            unit: 59,
          },
        ],
        payments: [{ code: '03', amountMinor: 1450 }],
      },
      buyer,
    )
    const pdf = await representation(doc, {
      stamp: '2026E308285AC0DD4D3C8DBA02AC6AD4AB58AB64',
      lookupUrl: lookupUrl('00', code, at),
    })
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-')
    const loaded = await PDFDocument.load(pdf)
    expect(loaded.getPageCount()).toBe(1)
    expect(loaded.getTitle()).toContain('DTE-03-M001P001-000000000000012')
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, pdf)
  })
})
