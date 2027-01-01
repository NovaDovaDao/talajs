/**
 * The *representación gráfica*: a printable PDF of a DTE for the customer, with what Hacienda
 * requires on it (the generation code, control number, stamp, model and transmission type, the
 * QR code to the public lookup) and the document's issuer, buyer, lines and totals. The layout
 * is the business's choice; this one is plain and fits one A4 page for a café's sale.
 */

import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib'
import { encode } from 'uqr'

interface Dte {
  identificacion: {
    tipoDte: string
    numeroControl: string
    codigoGeneracion: string
    tipoModelo: number
    tipoOperacion: number
    fecEmi: string
    horEmi: string
    ambiente: string
  }
  emisor: {
    nit: string
    nrc: string | null
    nombre: string
    nombreComercial?: string | null
    descActividad: string
    direccion: { complemento: string }
    telefono: string
    correo: string
  }
  receptor: {
    nit?: string | null
    numDocumento?: string | null
    nrc?: string | null
    nombre?: string | null
    descActividad?: string | null
    direccion?: { complemento: string } | null
    correo?: string | null
  } | null
  cuerpoDocumento: {
    cantidad: number
    descripcion: string
    precioUni: number
    montoDescu?: number
    ventaExenta: number
    ventaGravada: number
  }[]
  resumen: {
    totalExenta: number
    totalGravada: number
    subTotal?: number
    subTotalVentas?: number
    totalDescu?: number
    totalIva?: number
    tributos?: { codigo: string; valor: number }[] | null
    totalPagar: number
    totalLetras: string | null
  }
}

const NAMES: Record<string, string> = {
  '01': 'FACTURA',
  '03': 'COMPROBANTE DE CRÉDITO FISCAL',
  '05': 'NOTA DE CRÉDITO',
  '06': 'NOTA DE DÉBITO',
}

/** `tipoModelo` and `tipoOperacion` in words, on the PDF and on the receipt. */
export const modelName = (tipoModelo: number) => (tipoModelo === 2 ? 'Diferido' : 'Previo')
export const transmissionName = (tipoOperacion: number) =>
  tipoOperacion === 2 ? 'Contingencia' : 'Normal'

const money = (n: number) =>
  `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The standard fonts speak WinAnsi: keep accents, drop what they can't draw. */
const safe = (s: string | null | undefined) =>
  (s ?? '').replace(/[^ -~ -ÿ€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g, '?')

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const out: string[] = []
  let line = ''
  for (const word of safe(text).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (font.widthOfTextAtSize(next, size) <= width) line = next
    else {
      if (line) out.push(line)
      line = word
    }
  }
  if (line) out.push(line)
  return out
}

export async function representation(
  document: unknown,
  options: { stamp: string | null; lookupUrl: string },
): Promise<Uint8Array<ArrayBuffer>> {
  const dte = document as Dte
  const id = dte.identificacion
  const pdf = await PDFDocument.create()
  pdf.setTitle(`${NAMES[id.tipoDte] ?? 'DTE'} ${id.numeroControl}`)
  const page: PDFPage = pdf.addPage([595, 842]) // A4
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const margin = 40
  const width = 595 - margin * 2
  let y = 842 - margin
  const grey = rgb(0.35, 0.35, 0.35)

  const text = (s: string, x: number, size = 9, font = regular, color = rgb(0, 0, 0)) =>
    page.drawText(safe(s), { x, y, size, font, color })
  const right = (s: string, xRight: number, size = 9, font = regular, color = rgb(0, 0, 0)) =>
    page.drawText(safe(s), {
      x: xRight - font.widthOfTextAtSize(safe(s), size),
      y,
      size,
      font,
      color,
    })

  // Heading and identity, QR code on the right.
  text('DOCUMENTO TRIBUTARIO ELECTRÓNICO', margin, 10, bold, grey)
  y -= 16
  text(NAMES[id.tipoDte] ?? `DTE ${id.tipoDte}`, margin, 15, bold)
  y -= 20
  const qr = encode(options.lookupUrl, { ecc: 'M', border: 1 })
  const cell = 96 / qr.size
  const qrTop = 842 - margin
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.data[r]?.[c]) {
        page.drawRectangle({
          x: 595 - margin - 96 + c * cell,
          y: qrTop - (r + 1) * cell,
          width: cell,
          height: cell,
          color: rgb(0, 0, 0),
        })
      }
    }
  }
  const field = (label: string, value: string) => {
    text(label, margin, 8, regular, grey)
    text(value, margin + 120, 8.5, bold)
    y -= 12
  }
  field('Código de generación', id.codigoGeneracion)
  field('Número de control', id.numeroControl)
  field('Sello de recepción', options.stamp ?? 'Pendiente')
  field('Modelo de facturación', modelName(id.tipoModelo))
  field('Tipo de transmisión', transmissionName(id.tipoOperacion))
  field('Fecha y hora de generación', `${id.fecEmi} ${id.horEmi}`)
  if (id.ambiente !== '01') field('Ambiente', 'PRUEBAS (sin validez fiscal)')
  y -= 8

  // Issuer and buyer side by side.
  const half = width / 2 - 10
  const column = (x: number, title: string, rows: string[]) => {
    let yy = y
    page.drawText(title, { x, y: yy, size: 9, font: bold })
    yy -= 13
    for (const row of rows) {
      for (const line of wrap(row, regular, 8, half)) {
        page.drawText(line, { x, y: yy, size: 8, font: regular })
        yy -= 10.5
      }
    }
    return yy
  }
  const e = dte.emisor
  const r = dte.receptor
  const yIssuer = column(margin, 'EMISOR', [
    e.nombre,
    ...(e.nombreComercial ? [e.nombreComercial] : []),
    `NIT ${e.nit}${e.nrc ? ` · NRC ${e.nrc}` : ''}`,
    e.descActividad,
    e.direccion.complemento,
    `${e.telefono} · ${e.correo}`,
  ])
  const yBuyer = column(
    margin + width / 2 + 10,
    'RECEPTOR',
    r
      ? [
          r.nombre ?? 'Consumidor final',
          [
            r.nit || r.numDocumento ? `Doc. ${r.nit ?? r.numDocumento}` : '',
            r.nrc ? `NRC ${r.nrc}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          r.descActividad ?? '',
          r.direccion?.complemento ?? '',
          r.correo ?? '',
        ].filter(Boolean)
      : ['Consumidor final'],
  )
  y = Math.min(yIssuer, yBuyer) - 10

  // Lines.
  const cols = {
    qty: margin,
    desc: margin + 45,
    price: margin + 330,
    exempt: margin + 410,
    taxed: margin + width,
  }
  page.drawLine({
    start: { x: margin, y: y + 11 },
    end: { x: margin + width, y: y + 11 },
    thickness: 0.5,
    color: grey,
  })
  text('Cant.', cols.qty, 8, bold)
  text('Descripción', cols.desc, 8, bold)
  right('Precio unit.', cols.price + 60, 8, bold)
  right('Exentas', cols.exempt + 60, 8, bold)
  right('Gravadas', cols.taxed, 8, bold)
  y -= 14
  for (const line of dte.cuerpoDocumento) {
    const desc = wrap(line.descripcion, regular, 8.5, cols.price - cols.desc - 10)
    text(String(line.cantidad), cols.qty, 8.5)
    right(money(line.precioUni), cols.price + 60, 8.5)
    right(line.ventaExenta ? money(line.ventaExenta) : '', cols.exempt + 60, 8.5)
    right(line.ventaGravada ? money(line.ventaGravada) : '', cols.taxed, 8.5)
    for (const [i, part] of desc.entries()) {
      text(part, cols.desc, 8.5)
      if (i < desc.length - 1) y -= 10.5
    }
    if (line.montoDescu) {
      y -= 10.5
      text('Descuento', cols.desc, 8, regular, grey)
      right(`-${money(line.montoDescu)}`, cols.price + 60, 8, regular, grey)
    }
    y -= 13
    if (y < 140) break // one page: very long sales are summarised by their totals
  }
  page.drawLine({
    start: { x: margin, y: y + 6 },
    end: { x: margin + width, y: y + 6 },
    thickness: 0.5,
    color: grey,
  })
  y -= 8

  // Totals.
  const s = dte.resumen
  const iva = s.totalIva ?? s.tributos?.find((t) => t.codigo === '20')?.valor ?? 0
  const total = (label: string, value: number, strong = false) => {
    right(label, margin + width - 90, 9, strong ? bold : regular)
    right(money(value), margin + width, 9, strong ? bold : regular)
    y -= 13
  }
  if (s.totalDescu) total('Descuentos (ya restados)', s.totalDescu)
  if (s.totalExenta) total('Ventas exentas', s.totalExenta)
  total(id.tipoDte === '01' ? 'Ventas gravadas (IVA incluido)' : 'Ventas gravadas', s.totalGravada)
  if (iva) total(id.tipoDte === '01' ? 'IVA incluido' : 'IVA 13%', iva)
  total('Total a pagar', s.totalPagar, true)
  if (s.totalLetras) {
    y -= 4
    text(`Son: ${s.totalLetras}`, margin, 8.5, regular, grey)
  }
  return pdf.save() as Promise<Uint8Array<ArrayBuffer>>
}
