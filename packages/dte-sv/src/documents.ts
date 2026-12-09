/**
 * Hacienda's document structures: consumer invoices (`01`, schema fe-f-v2), tax-credit invoices
 * (`03`, fe-ccf-v4), and the invalidation (v3) and contingency (v4) events.
 *
 * Builders take plain data (no Tala types) so they can be tested against Hacienda's published
 * schemas on their own. Money comes in as integer cents; line fields go out with up to 8
 * decimals and summary fields with 2, as the Manual funcional's rounding rules require.
 */

import { amountInWords } from './letras.js'

export type Ambiente = '00' | '01'
export type DteType = '01' | '03' | '05' | '06'

export interface Address {
  /** CAT-012, e.g. "06" (San Salvador). */
  departamento: string
  /** CAT-013, e.g. "23" (San Salvador Centro). */
  municipio: string
  /** CAT-008, e.g. "14". */
  distrito: string
  complemento: string
}

export interface Issuer {
  /** 14 or 9 digits, no dashes. */
  nit: string
  nrc: string
  /** Legal name. */
  nombre: string
  nombreComercial: string | null
  /** CAT-019, e.g. "56101" (restaurants). */
  codActividad: string
  descActividad: string
  direccion: Address
  telefono: string
  correo: string
}

export interface PointOfSale {
  /** CAT-009: "01" branch, "02" head office, "04" warehouse, "07" yard. */
  tipoEstablecimiento: string
  /** The business's own code, in the control number: M/B/S/P + 3 digits, e.g. "M001". */
  codEstable: string
  /** The business's own code, in the control number: P + 3 digits, e.g. "P001". */
  codPuntoVenta: string
  /** Hacienda's codes for the establishment and point of sale (4 characters), for events. */
  codEstableMH: string
  codPuntoVentaMH: string
}

/** A person responsible for the establishment, named in events. */
export interface Responsible {
  nombre: string
  /** CAT-022: "13" DUI, "36" NIT, "03" passport, "02" residence card, "37" other. */
  tipoDocumento: string
  numDocumento: string
}

/** The buyer of a tax-credit invoice. */
export interface Taxpayer {
  nit: string
  nrc: string
  nombre: string
  nombreComercial: string | null
  codActividad: string
  descActividad: string
  direccion: Address
  telefono: string | null
  correo: string | null
}

/**
 * A consumer who chose to give details (never required under $25,000). Only what they gave;
 * the rest goes out as null.
 */
export interface Consumer {
  nombre?: string | null
  correo?: string | null
  telefono?: string | null
  /** CAT-022 and the number, if they gave an ID. */
  tipoDocumento?: string | null
  numDocumento?: string | null
}

export interface SaleLine {
  description: string
  quantity: number
  /** What the customer pays for the line, tax included, after its discount. */
  grossMinor: number
  /** The line's discount, tax included: its price before it is `grossMinor + discountMinor`. */
  discountMinor?: number
  /** The line's share of the order's tax. */
  taxMinor: number
  /** 1300 for IVA 13%; 0 for exempt. */
  taxRateBps: number
  /** CAT-011: 1 goods, 2 services, 3 both. */
  itemType: number
  /** CAT-014, 59 = unit. */
  unit: number
  code?: string | null
}

export interface SalePayment {
  /** CAT-017: "01" cash, "02" debit card, "03" credit card, "05" transfer, "99" other. */
  code: string
  amountMinor: number
  reference?: string | null
}

export interface Header {
  ambiente: Ambiente
  numeroControl: string
  /** UUID v4, upper case. */
  codigoGeneracion: string
  issuedAt: Date
  /** Issued in contingency (deferred model): CAT-005 type, and a reason (required for 5). */
  contingency?: { type: number; reason: string | null } | null
}

export interface Sale {
  issuer: Issuer
  pointOfSale: PointOfSale
  lines: SaleLine[]
  payments: SalePayment[]
  observations?: string | null
}

export class DocumentError extends Error {
  override name = 'DocumentError'
}

export const IVA_BPS = 1300
export const IVA_NAME = 'Impuesto al Valor Agregado 13%'

const round = (n: number, places: number) => {
  const f = 10 ** places
  return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f
}
const r8 = (n: number) => round(n, 8)
const r2 = (n: number) => round(n, 2)
const usd = (minor: number) => minor / 100

/** Date and time in El Salvador (UTC−6, no daylight saving), as Hacienda wants them. */
export function salvadorDateTime(at: Date) {
  const local = new Date(at.getTime() - 6 * 3600_000).toISOString()
  return { date: local.slice(0, 10), time: local.slice(11, 19) }
}

/** `DTE-01-M001P001-000000000000042`. */
export function controlNumber(type: string, pos: PointOfSale, sequence: number) {
  if (!/^[MBSP]\d{3}$/.test(pos.codEstable)) {
    throw new DocumentError('The establishment code must be M, B, S or P and 3 digits (M001)')
  }
  if (!/^P\d{3}$/.test(pos.codPuntoVenta)) {
    throw new DocumentError('The point-of-sale code must be P and 3 digits (P001)')
  }
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999_999_999_999_999) {
    throw new DocumentError(`Sequence out of range: ${sequence}`)
  }
  return `DTE-${type}-${pos.codEstable}${pos.codPuntoVenta}-${String(sequence).padStart(15, '0')}`
}

/** A new `codigoGeneracion`: UUID v4, upper case. */
export const generationCode = () => crypto.randomUUID().toUpperCase()

/** The public lookup link for a document's QR code. */
export function lookupUrl(ambiente: Ambiente, codigoGeneracion: string, issuedAt: Date) {
  const q = new URLSearchParams({
    ambiente,
    codGen: codigoGeneracion,
    fechaEmi: salvadorDateTime(issuedAt).date,
  })
  return `https://admin.factura.gob.sv/consultaPublica?${q}`
}

function identification(header: Header, type: DteType, version: number) {
  const { date, time } = salvadorDateTime(header.issuedAt)
  const c = header.contingency
  if (c && (c.type < 1 || c.type > 5)) throw new DocumentError('Contingency type is 1 to 5')
  if (c?.type === 5 && !c.reason?.trim())
    throw new DocumentError('Contingency type 5 needs a reason')
  return {
    version,
    ambiente: header.ambiente,
    tipoDte: type,
    numeroControl: header.numeroControl,
    codigoGeneracion: header.codigoGeneracion,
    tipoModelo: c ? 2 : 1,
    tipoOperacion: c ? 2 : 1,
    tipoContingencia: c ? c.type : null,
    motivoContin: c ? c.reason?.trim().slice(0, 500) || null : null,
    fecEmi: date,
    horEmi: time,
    tipoMoneda: 'USD',
  }
}

function issuerSection(issuer: Issuer, pos: PointOfSale) {
  return {
    nit: issuer.nit,
    nrc: issuer.nrc,
    nombre: issuer.nombre,
    codActividad: issuer.codActividad,
    descActividad: issuer.descActividad,
    nombreComercial: issuer.nombreComercial,
    direccion: issuer.direccion,
    telefono: issuer.telefono,
    correo: issuer.correo,
    codEstable: pos.codEstable,
    codPuntoVenta: pos.codPuntoVenta,
  }
}

/**
 * A line's unit price before its discount, what it sells for after it (`venta`), and the
 * discount (`montoDescu`), so that `precioUni × cantidad − montoDescu = venta`. `net`: the
 * document's prices exclude IVA (tax-credit invoices, notes). Without a discount it's exactly
 * the price × quantity, as before discounts existed.
 */
function lineAmounts(l: SaleLine, net: boolean) {
  const discount = l.discountMinor ?? 0
  const sold = usd(net ? l.grossMinor - l.taxMinor : l.grossMinor)
  if (discount <= 0) {
    const precioUni = r8(sold / l.quantity)
    return { precioUni, venta: r8(precioUni * l.quantity), montoDescu: 0 }
  }
  const listGross = usd(l.grossMinor + discount)
  const list = net && l.taxRateBps === IVA_BPS ? listGross / (1 + IVA_BPS / 10_000) : listGross
  const precioUni = r8(list / l.quantity)
  const venta = r8(sold)
  return { precioUni, venta, montoDescu: Math.max(0, r8(precioUni * l.quantity - venta)) }
}

function checkLines(lines: SaleLine[]) {
  if (lines.length === 0) throw new DocumentError('A document needs at least one line')
  if (lines.length > 2000) throw new DocumentError('A document can have at most 2000 lines')
  for (const l of lines) {
    if (l.taxRateBps !== IVA_BPS && l.taxRateBps !== 0) {
      throw new DocumentError(
        `"${l.description}" has a ${l.taxRateBps / 100}% tax rate; Hacienda's documents take IVA 13% or exempt`,
      )
    }
    if (l.taxRateBps === 0 && l.taxMinor !== 0) throw new DocumentError('Exempt lines carry no tax')
    if (!(l.quantity > 0)) throw new DocumentError('Line quantities must be positive')
    if ((l.discountMinor ?? 0) < 0) throw new DocumentError('Discounts cannot be negative')
  }
}

function payments(sale: Sale, totalPagar: number) {
  if (sale.payments.length === 0) return null
  const paid = r2(sale.payments.reduce((s, p) => s + usd(p.amountMinor), 0))
  if (Math.abs(paid - totalPagar) > 0.01) {
    throw new DocumentError(`Payments (${paid}) don't add up to the total (${totalPagar})`)
  }
  return sale.payments.map((p) => ({
    codigo: p.code,
    montoPago: r2(usd(p.amountMinor)),
    referencia: p.reference?.slice(0, 50) || null,
    plazo: null,
    periodo: null,
  }))
}

/** Consumer invoice (`01`): prices include IVA, shown per line as `ivaItem`. */
export function consumerInvoice(header: Header, sale: Sale, consumer: Consumer | null = null) {
  checkLines(sale.lines)
  const body = sale.lines.map((l, i) => {
    const { precioUni, venta: amount, montoDescu } = lineAmounts(l, false)
    const taxed = l.taxRateBps === IVA_BPS
    return {
      numItem: i + 1,
      tipoItem: l.itemType,
      numeroDocumento: null,
      cantidad: r8(l.quantity),
      codigo: l.code?.slice(0, 25) || null,
      codTributo: null,
      uniMedida: l.unit,
      descripcion: l.description.slice(0, 1500),
      precioUni,
      montoDescu,
      ventaNoSuj: 0,
      ventaExenta: taxed ? 0 : amount,
      ventaGravada: taxed ? amount : 0,
      tributos: null,
      psv: 0,
      noGravado: 0,
      ivaItem: taxed ? r8(usd(l.taxMinor)) : 0,
    }
  })
  const totalExenta = r2(body.reduce((s, l) => s + l.ventaExenta, 0))
  const totalGravada = r2(body.reduce((s, l) => s + l.ventaGravada, 0))
  const subTotal = r2(totalExenta + totalGravada)
  const totalIva = r2(body.reduce((s, l) => s + l.ivaItem, 0))
  const cents = Math.round(subTotal * 100)
  const hasConsumer =
    consumer && Object.values(consumer).some((v) => typeof v === 'string' && v.trim())
  return {
    identificacion: identification(header, '01', 2),
    documentoRelacionado: null,
    emisor: issuerSection(sale.issuer, sale.pointOfSale),
    receptor: hasConsumer
      ? {
          tipoDocumento: consumer.numDocumento ? (consumer.tipoDocumento ?? null) : null,
          numDocumento: consumer.numDocumento || null,
          nrc: null,
          nombre: consumer.nombre || null,
          codActividad: null,
          descActividad: null,
          direccion: null,
          telefono: consumer.telefono || null,
          correo: consumer.correo || null,
        }
      : null,
    otrosDocumentos: null,
    ventaTercero: null,
    cuerpoDocumento: body,
    resumen: {
      totalNoSuj: 0,
      totalExenta,
      totalGravada,
      subTotalVentas: subTotal,
      descuNoSuj: 0,
      descuExenta: 0,
      descuGravada: 0,
      porcentajeDescuento: 0,
      totalDescu: r2(body.reduce((s, l) => s + l.montoDescu, 0)),
      tributos: null,
      subTotal,
      ivaRete: 0,
      montoTotalOperacion: subTotal,
      totalNoGravado: 0,
      totalPagar: subTotal,
      totalLetras: amountInWords(cents),
      totalIva,
      saldoFavor: 0,
      condicionOperacion: 1,
      pagos: payments(sale, subTotal),
      numPagoElectronico: null,
      observaciones: sale.observations?.slice(0, 3000) || null,
    },
    apendice: null,
  }
}

/** Tax-credit invoice (`03`): net prices, IVA in the summary's `tributos`. */
export function taxCreditInvoice(header: Header, sale: Sale, buyer: Taxpayer) {
  checkLines(sale.lines)
  const body = sale.lines.map((l, i) => {
    const taxed = l.taxRateBps === IVA_BPS
    const { precioUni, venta: amount, montoDescu } = lineAmounts(l, true)
    return {
      numItem: i + 1,
      tipoItem: l.itemType,
      numeroDocumento: null,
      codigo: l.code?.slice(0, 25) || null,
      codTributo: null,
      descripcion: l.description.slice(0, 1500),
      cantidad: r8(l.quantity),
      uniMedida: l.unit,
      precioUni,
      montoDescu,
      ventaNoSuj: 0,
      ventaExenta: taxed ? 0 : amount,
      ventaGravada: taxed ? amount : 0,
      tributos: taxed ? ['20'] : null,
      psv: 0,
      noGravado: 0,
    }
  })
  const totalExenta = r2(body.reduce((s, l) => s + l.ventaExenta, 0))
  const totalGravada = r2(body.reduce((s, l) => s + l.ventaGravada, 0))
  const subTotal = r2(totalExenta + totalGravada)
  const iva = r2(sale.lines.reduce((s, l) => s + usd(l.taxMinor), 0))
  const total = r2(subTotal + iva)
  return {
    identificacion: identification(header, '03', 4),
    documentoRelacionado: null,
    emisor: issuerSection(sale.issuer, sale.pointOfSale),
    receptor: {
      nit: buyer.nit,
      nrc: buyer.nrc,
      nombre: buyer.nombre,
      codActividad: buyer.codActividad,
      descActividad: buyer.descActividad,
      nombreComercial: buyer.nombreComercial,
      direccion: buyer.direccion,
      telefono: buyer.telefono,
      correo: buyer.correo,
    },
    otrosDocumentos: null,
    ventaTercero: null,
    cuerpoDocumento: body,
    resumen: {
      totalNoSuj: 0,
      totalExenta,
      totalGravada,
      subTotalVentas: subTotal,
      descuNoSuj: 0,
      descuExenta: 0,
      descuGravada: 0,
      porcentajeDescuento: 0,
      totalDescu: r2(body.reduce((s, l) => s + l.montoDescu, 0)),
      tributos: totalGravada > 0 ? [{ codigo: '20', descripcion: IVA_NAME, valor: iva }] : null,
      subTotal,
      ivaPerci: 0,
      ivaRete: 0,
      montoTotalOperacion: total,
      totalNoGravado: 0,
      totalPagar: total,
      totalLetras: amountInWords(Math.round(total * 100)),
      saldoFavor: 0,
      condicionOperacion: 1,
      pagos: payments(sale, total),
      numPagoElectronico: null,
      observaciones: sale.observations?.slice(0, 3000) || null,
    },
    apendice: null,
  }
}

/** CAT-024. */
export type InvalidationReason = 1 | 2 | 3

export interface InvalidationInput {
  ambiente: Ambiente
  codigoGeneracion: string
  at: Date
  issuer: Issuer
  pointOfSale: PointOfSale
  /** The document being invalidated, as sent and stamped. */
  original: {
    tipoDte: string
    codigoGeneracion: string
    selloRecibido: string
    numeroControl: string
    issuedAt: Date
    /** Its buyer, if any (a tax-credit invoice's NIT, or the consumer's ID). */
    receptor?: {
      tipoDocumento: string | null
      numDocumento: string | null
      nombre: string | null
      telefono?: string | null
      correo?: string | null
    } | null
  }
  reason: InvalidationReason
  /** Required for 1 and 3: the stamped document that replaces it. */
  replacementCode?: string | null
  note?: string | null
  responsible: Responsible
  /** Who asked for it; defaults to the responsible person. */
  requestedBy?: Responsible | null
}

export function invalidationEvent(input: InvalidationInput) {
  if (input.reason !== 2 && !input.replacementCode) {
    throw new DocumentError('Invalidating for an error needs the replacement document first')
  }
  const { date, time } = salvadorDateTime(input.at)
  const who = input.requestedBy ?? input.responsible
  const r = input.original.receptor
  return {
    identificacion: {
      version: 3,
      ambiente: input.ambiente,
      codigoGeneracion: input.codigoGeneracion,
      fecEmi: date,
      horEmi: time,
      fusion: null,
    },
    emisor: {
      nit: input.issuer.nit,
      nombre: input.issuer.nombre,
      codEstableMH: input.pointOfSale.codEstableMH,
      codEstable: input.pointOfSale.codEstable,
      codPuntoVentaMH: input.pointOfSale.codPuntoVentaMH,
      codPuntoVenta: input.pointOfSale.codPuntoVenta,
      telefono: input.issuer.telefono,
      correo: input.issuer.correo,
    },
    documento: {
      tipoDte: input.original.tipoDte,
      codigoGeneracion: input.original.codigoGeneracion,
      selloRecibido: input.original.selloRecibido,
      numeroControl: input.original.numeroControl,
      fecEmi: salvadorDateTime(input.original.issuedAt).date,
      codigoGeneracionR: input.reason === 2 ? null : (input.replacementCode ?? null),
      tipoDocumento: r?.numDocumento ? r.tipoDocumento : null,
      numDocumento: r?.numDocumento || null,
      nombre: r?.nombre || null,
      telefono: r?.telefono || null,
      correo: r?.correo || null,
    },
    motivo: {
      tipoAnulacion: input.reason,
      motivoAnulacion: input.note?.trim().slice(0, 200) || null,
      nombreResponsable: input.responsible.nombre.slice(0, 100),
      tipDocResponsable: input.responsible.tipoDocumento,
      numDocResponsable: input.responsible.numDocumento,
      nombreSolicita: who.nombre.slice(0, 100),
      tipDocSolicita: who.tipoDocumento,
      numDocSolicita: who.numDocumento,
    },
  }
}

export interface ContingencyInput {
  ambiente: Ambiente
  codigoGeneracion: string
  /** When the event is sent. */
  at: Date
  issuer: Issuer
  pointOfSale: PointOfSale
  responsible: Responsible
  documents: { tipoDte: string; codigoGeneracion: string }[]
  from: Date
  to: Date
  type: number
  reason: string | null
}

export function contingencyEvent(input: ContingencyInput) {
  if (input.documents.length === 0 || input.documents.length > 1000) {
    throw new DocumentError('A contingency event lists 1 to 1000 documents')
  }
  const now = salvadorDateTime(input.at)
  const from = salvadorDateTime(input.from)
  const to = salvadorDateTime(input.to)
  return {
    identificacion: {
      version: 4,
      ambiente: input.ambiente,
      codigoGeneracion: input.codigoGeneracion,
      fTransmision: now.date,
      hTransmision: now.time,
    },
    emisor: {
      nit: input.issuer.nit,
      nombre: input.issuer.nombre,
      nombreResponsable: input.responsible.nombre.slice(0, 100),
      tipoDocResponsable: input.responsible.tipoDocumento,
      numeroDocResponsable: input.responsible.numDocumento,
      tipoEstablecimiento: input.pointOfSale.tipoEstablecimiento,
      codEstableMH: input.pointOfSale.codEstableMH,
      codPuntoVentaMH: input.pointOfSale.codPuntoVentaMH,
      telefono: input.issuer.telefono,
      correo: input.issuer.correo,
    },
    detalleDTE: input.documents.map((d, i) => ({
      noItem: i + 1,
      tipoDoc: d.tipoDte,
      codigoGeneracion: d.codigoGeneracion,
    })),
    motivo: {
      fInicio: from.date,
      fFin: to.date,
      hInicio: from.time,
      hFin: to.time,
      tipoContingencia: input.type,
      motivoContingencia: input.reason?.trim().slice(0, 500) || null,
    },
  }
}

/** The tax-credit invoice a note adjusts. */
export interface RelatedDocument {
  tipoDte: string
  codigoGeneracion: string
  issuedAt: Date
}

/**
 * Credit note (`05`, schema fe-nc-v4) or debit note (`06`, fe-nd-v4) on a tax-credit invoice:
 * net amounts, IVA per line and in the summary, each line pointing at the invoice.
 */
export function adjustmentNote(
  type: '05' | '06',
  header: Header,
  sale: Sale,
  buyer: Taxpayer,
  related: RelatedDocument,
) {
  checkLines(sale.lines)
  const relatedCode = related.codigoGeneracion
  const body = sale.lines.map((l, i) => {
    const taxed = l.taxRateBps === IVA_BPS
    const precioUni = r8(usd(l.grossMinor - l.taxMinor) / l.quantity)
    const amount = r8(precioUni * l.quantity)
    return {
      numItem: i + 1,
      tipoItem: l.itemType,
      numeroDocumento: relatedCode,

      cantidad: r8(l.quantity),
      codigo: l.code?.slice(0, 25) || null,
      codTributo: null,
      uniMedida: l.unit,
      descripcion: l.description.slice(0, 1500),
      precioUni,
      montoDescu: 0,
      ventaNoSuj: 0,
      ventaExenta: taxed ? 0 : amount,
      ventaGravada: taxed ? amount : 0,
      tributos: taxed ? ['20'] : null,
      noGravado: 0,
      ivaPerci: 0,
      totalIva: taxed ? r8(usd(l.taxMinor)) : 0,
      ivaRete: 0,
    }
  })
  const totalExenta = r2(body.reduce((s, l) => s + l.ventaExenta, 0))
  const totalGravada = r2(body.reduce((s, l) => s + l.ventaGravada, 0))
  const subTotal = r2(totalExenta + totalGravada)
  const iva = r2(sale.lines.reduce((s, l) => s + usd(l.taxMinor), 0))
  const total = r2(subTotal + iva)
  const {
    codEstable: _e,
    codPuntoVenta: _p,
    ...emisor
  } = issuerSection(sale.issuer, sale.pointOfSale)
  return {
    identificacion: { ...identification(header, type, 4), fusion: null },
    documentoRelacionado: [
      {
        tipoDocumento: related.tipoDte,
        tipoGeneracion: 2, // electronic
        numeroDocumento: relatedCode,
        fechaEmision: salvadorDateTime(related.issuedAt).date,
      },
    ],
    emisor,
    receptor: {
      tipoDocumento: '36', // NIT
      numDocumento: buyer.nit,
      nrc: buyer.nrc,
      nombre: buyer.nombre,
      codActividad: buyer.codActividad,
      descActividad: buyer.descActividad,
      nombreComercial: buyer.nombreComercial,
      direccion: buyer.direccion,
      telefono: buyer.telefono,
      correo: buyer.correo,
    },
    ventaTercero: null,
    cuerpoDocumento: body,
    resumen: {
      totalNoSuj: 0,
      totalExenta,
      totalGravada,
      subTotalVentas: subTotal,
      totalDescu: 0,
      tributos: totalGravada > 0 ? [{ codigo: '20', descripcion: IVA_NAME, valor: iva }] : null,
      montoTotalOperacion: total,
      ivaPerci: 0,
      totalIva: iva,
      ivaRete: 0,
      totalNoGravado: 0,
      totalPagar: total,
      totalLetras: amountInWords(Math.round(total * 100)),
      condicionOperacion: 1,
      ...(type === '06' ? { numPagoElectronico: null } : {}),
      observaciones: sale.observations?.slice(0, 3000) || null,
      codigoRetencionMH: null,
    },
    apendice: null,
  }
}
