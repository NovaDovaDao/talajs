/**
 * The F-07 (IVA) annexes Hacienda asks for each month, from the documents Tala issued, as the
 * *Manual de usuario para carga de archivo de los anexos de la declaración F-07* (v14) lays them
 * out: no header, `;` between columns, CRLF, two decimals with a point, dates DD/MM/AAAA,
 * Windows-1252, file names of at most 25 characters.
 *
 * - Annex 1, **ventas a contribuyentes**: one line per tax-credit invoice (03), credit note (05)
 *   and debit note (06).
 * - Annex 2, **ventas a consumidor final**: one line per day for invoices (01), with the first
 *   and last generation codes of the day.
 * - **Documentos anulados**: one line per document invalidated in the month (detail type `D`).
 *
 * Invalidated documents stay out of annexes 1 and 2: they're reported as voided instead.
 */

import type { StoredDocument } from '@talajs/api'

export interface RentaCodes {
  /** CAT "tipo de operación" for Renta, e.g. "1" (gravada). */
  tipoOperacion: string
  /** "Tipo de ingreso", e.g. "3" (actividades comerciales). */
  tipoIngreso: string
}

interface Summary {
  totalNoSuj?: number
  totalExenta?: number
  totalGravada?: number
  totalPagar?: number
  montoTotalOperacion?: number
  tributos?: { codigo: string; valor: number }[] | null
}

interface Dte {
  identificacion: {
    tipoDte: string
    numeroControl: string
    codigoGeneracion: string
    fecEmi: string
    horEmi: string
  }
  receptor: {
    nit?: string | null
    nrc?: string | null
    numDocumento?: string | null
    nombre?: string | null
  } | null
  resumen: Summary
}

interface Invalidation {
  identificacion: { fecEmi: string }
  documento: {
    tipoDte: string
    codigoGeneracion: string
    selloRecibido: string
    numeroControl: string | null
  }
}

const amount = (n: number | undefined) => (Math.round((n ?? 0) * 100) / 100).toFixed(2)
/** YYYY-MM-DD → DD/MM/AAAA. */
const date = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
/** Text that can't break a line or a column. */
const text = (s: string | null | undefined) =>
  (s ?? '')
    .replace(/[;\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const noDashes = (s: string) => s.replace(/-/g, '')

const inMonth = (fecEmi: string, month: string) => fecEmi.startsWith(`${month}-`)

/** Windows-1252, as Hacienda's upload expects; characters it lacks become "?". */
export function windows1252(s: string): Uint8Array<ArrayBuffer> {
  const extra: Record<string, number> = {
    '€': 0x80,
    '‚': 0x82,
    ƒ: 0x83,
    '„': 0x84,
    '…': 0x85,
    '†': 0x86,
    '‡': 0x87,
    ˆ: 0x88,
    '‰': 0x89,
    Š: 0x8a,
    '‹': 0x8b,
    Œ: 0x8c,
    Ž: 0x8e,
    '‘': 0x91,
    '’': 0x92,
    '“': 0x93,
    '”': 0x94,
    '•': 0x95,
    '–': 0x96,
    '—': 0x97,
    '˜': 0x98,
    '™': 0x99,
    š: 0x9a,
    '›': 0x9b,
    œ: 0x9c,
    ž: 0x9e,
    Ÿ: 0x9f,
  }
  const out = new Uint8Array(s.length)
  let i = 0
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 63
    out[i++] = code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : (extra[ch] ?? 63)
  }
  return out.slice(0, i)
}

const lines = (rows: string[][]) => rows.map((r) => `${r.join(';')}\r\n`).join('')

/** Accepted (not invalidated) documents of these types issued in the month, in issue order. */
function issued(documents: StoredDocument[], types: string[], month: string) {
  return documents
    .filter((d) => d.status === 'ACCEPTED' && types.some((t) => d.kind === `sv:${t}`))
    .map((d) => ({ doc: d, dte: d.document as Dte }))
    .filter(({ dte }) => inMonth(dte.identificacion.fecEmi, month))
    .sort(
      (a, b) =>
        `${a.dte.identificacion.fecEmi} ${a.dte.identificacion.horEmi}`.localeCompare(
          `${b.dte.identificacion.fecEmi} ${b.dte.identificacion.horEmi}`,
        ) || a.dte.identificacion.numeroControl.localeCompare(b.dte.identificacion.numeroControl),
    )
}

const iva = (s: Summary) => s.tributos?.find((t) => t.codigo === '20')?.valor ?? 0

/** Annex 1: ventas a contribuyentes, one line per tax-credit invoice. */
export function taxpayerSales(documents: StoredDocument[], month: string, renta: RentaCodes) {
  return lines(
    issued(documents, ['03', '05', '06'], month).map(({ doc, dte }) => {
      const s = dte.resumen
      const exenta = amount(s.totalExenta)
      const noSuj = amount(s.totalNoSuj)
      const gravada = amount(s.totalGravada)
      const debito = amount(iva(s))
      const total = (Number(exenta) + Number(noSuj) + Number(gravada) + Number(debito)).toFixed(2)
      // The buyer's NRC (or NIT), digits only; no DUI for businesses.
      const buyer = noDashes(
        dte.receptor?.nrc || dte.receptor?.nit || dte.receptor?.numDocumento || '',
      )
      return [
        date(dte.identificacion.fecEmi),
        '4', // DTE
        dte.identificacion.tipoDte,
        noDashes(dte.identificacion.numeroControl),
        doc.stamp ?? '',
        noDashes(dte.identificacion.codigoGeneracion),
        '', // control interno: blank for DTE
        buyer,
        text(dte.receptor?.nombre),
        exenta,
        noSuj,
        gravada,
        debito,
        '0.00',
        '0.00',
        total,
        '',
        renta.tipoOperacion,
        renta.tipoIngreso,
        '1',
      ]
    }),
  )
}

/** Annex 2: ventas a consumidor final, one line per day for invoices. */
export function consumerSales(documents: StoredDocument[], month: string, renta: RentaCodes) {
  const days = new Map<string, Dte[]>()
  for (const { dte } of issued(documents, ['01'], month)) {
    const day = dte.identificacion.fecEmi
    days.set(day, [...(days.get(day) ?? []), dte])
  }
  return lines(
    [...days.entries()].map(([day, dtes]) => {
      const sum = (k: 'totalExenta' | 'totalNoSuj' | 'totalGravada') =>
        dtes.reduce((t, d) => t + Math.round((d.resumen[k] ?? 0) * 100), 0) / 100
      const exenta = sum('totalExenta')
      const noSuj = sum('totalNoSuj')
      const gravada = sum('totalGravada') // IVA included on invoices
      return [
        date(day),
        '4',
        '01',
        'N/A',
        'N/A',
        'N/A',
        'N/A',
        dtes[0]?.identificacion.codigoGeneracion ?? '',
        dtes.at(-1)?.identificacion.codigoGeneracion ?? '',
        '', // cash register number: blank for DTE
        amount(exenta),
        '0.00',
        amount(noSuj),
        amount(gravada),
        '0.00',
        '0.00',
        '0.00',
        '0.00',
        '0.00',
        amount(exenta + noSuj + gravada),
        renta.tipoOperacion,
        renta.tipoIngreso,
        '2',
      ]
    }),
  )
}

/** Documentos anulados: the documents whose invalidation was accepted in the month. */
export function voidedDocuments(documents: StoredDocument[], month: string) {
  return lines(
    documents
      .filter((d) => d.kind === 'sv:invalidation' && d.status === 'ACCEPTED')
      .map((d) => d.document as Invalidation)
      .filter((e) => inMonth(e.identificacion.fecEmi, month))
      .map((e) => [
        e.documento.numeroControl ?? '',
        '4',
        '0',
        '0',
        e.documento.tipoDte,
        'D', // DTE invalidado
        e.documento.selloRecibido,
        '0',
        '0',
        e.documento.codigoGeneracion,
      ]),
  )
}
