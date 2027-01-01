/**
 * El Salvador's DTE as a Tala fiscal adapter:
 *
 *     createTalaApp({ ..., fiscal: dteSv(), encryptionKey })
 *
 * Each business connects under Settings → Tax documents with its issuer details, Hacienda API
 * password and signing certificate; stores get their establishment codes, registers their
 * point-of-sale codes, payment types Hacienda's payment code.
 */

import {
  type FiscalAccountContext,
  type FiscalAdapter,
  FiscalError,
  type FiscalSale,
  type FiscalTaxProfile,
  type StoredDocument,
  type Transmission,
} from '@talajs/api'
import {
  consumerSales,
  type RentaCodes,
  taxpayerSales,
  voidedDocuments,
  windows1252,
} from './books.js'
import {
  CertificateError,
  makeTestCertificate,
  readCertificate,
  signDocument,
} from './certificate.js'
import {
  acceptedAnother,
  alreadyInvalidated,
  type HaciendaError,
  HaciendaUnreachable,
  haciendaClient,
  type Reception,
  reception,
} from './client.js'
import {
  type Ambiente,
  adjustmentNote,
  type Consumer,
  consumerInvoice,
  contingencyEvent,
  controlNumber,
  DocumentError,
  generationCode,
  type Issuer,
  IVA_BPS,
  invalidationEvent,
  lookupUrl,
  type PointOfSale,
  type Responsible,
  type SaleLine,
  salvadorDateTime,
  type Taxpayer,
  taxCreditInvoice,
} from './documents.js'
import { FORMS } from './forms.js'
import { mockHacienda } from './mock.js'
import { representation } from './pdf.js'

export const DTE_SV = 'dte-sv'

export const ADJUSTMENT_KINDS = {
  'sv:05': 'Nota de crédito',
  'sv:06': 'Nota de débito',
} as const

export const DTE_KINDS = {
  'sv:01': 'Factura',
  'sv:03': 'Comprobante de crédito fiscal',
} as const

export interface DteSvOptions {
  /**
   * For trying Tala without Hacienda: documents are signed with a throwaway key and "sent" to a
   * stand-in that stamps them. Never in production.
   */
  mock?: boolean
  /** Replace `fetch` (tests). */
  fetch?: typeof fetch
  /** Sent as User-Agent to Hacienda. */
  userAgent?: string
}

interface Config {
  issuer: Issuer
  responsible: Responsible
  /** CAT-011 for every line, unless an item says otherwise: 1 goods, 2 services, 3 both. */
  itemType: number
  /** CAT-014 for every line: 59 = unit. */
  unit: number
  /** Renta codes for the F-07 sales annexes. */
  renta?: RentaCodes
}

interface StoreFiscal {
  tipoEstablecimiento: string
  codEstable: string
  codEstableMH: string
  codPuntoVenta: string
  codPuntoVentaMH: string
}

// ── settings ────────────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const digits = (v: unknown) => str(v).replace(/[\s-]/g, '')
const optional = (v: unknown) => str(v) || null

function need(value: string, label: string, test?: RegExp, hint?: string) {
  if (!value) throw new FiscalError(`${label} is required`)
  if (test && !test.test(value)) throw new FiscalError(`${label} ${hint ?? 'is not valid'}`)
  return value
}

const NIT = /^(\d{9}|\d{14})$/
const NRC = /^\d{1,8}$/
const ACTIVITY = /^\d{5,6}$/
const TWO = /^\d{2}$/
const PHONE = /^[\d +()-]{8,30}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function address(input: unknown, who: string) {
  const a = (input ?? {}) as Record<string, unknown>
  return {
    departamento: need(
      str(a.departamento),
      `${who}: department code`,
      TWO,
      'is 2 digits (CAT-012)',
    ),
    municipio: need(str(a.municipio), `${who}: municipality code`, TWO, 'is 2 digits (CAT-013)'),
    distrito: need(str(a.distrito), `${who}: district code`, TWO, 'is 2 digits (CAT-008)'),
    complemento: need(str(a.complemento ?? a.line), `${who}: address`).slice(0, 200),
  }
}

function issuerOf(input: unknown): Issuer {
  const i = (input ?? {}) as Record<string, unknown>
  return {
    nit: need(digits(i.nit), 'NIT', NIT, 'is 9 or 14 digits'),
    nrc: need(digits(i.nrc), 'NRC', NRC, 'is up to 8 digits'),
    nombre: need(str(i.nombre), 'Legal name').slice(0, 250),
    nombreComercial: optional(i.nombreComercial)?.slice(0, 150) ?? null,
    codActividad: need(
      digits(i.codActividad),
      'Activity code',
      ACTIVITY,
      'is 5 or 6 digits (CAT-019)',
    ),
    descActividad: need(str(i.descActividad), 'Activity').slice(0, 150),
    direccion: address(i.direccion, 'Issuer'),
    telefono: need(str(i.telefono), 'Phone', PHONE),
    correo: need(str(i.correo), 'Email', EMAIL),
  }
}

function responsibleOf(input: unknown): Responsible {
  const r = (input ?? {}) as Record<string, unknown>
  return {
    nombre: need(str(r.nombre), 'Responsible person').slice(0, 100),
    tipoDocumento: need(
      str(r.tipoDocumento) || '13',
      'ID type',
      /^(13|36|03|02|37)$/,
      'is 13 (DUI), 36 (NIT), 03, 02 or 37',
    ),
    numDocumento: need(digits(r.numDocumento), 'ID number').slice(0, 20),
  }
}

const config = (account: FiscalAccountContext) => account.config as unknown as Config
const rentaOf = (account: FiscalAccountContext): RentaCodes =>
  config(account).renta ?? { tipoOperacion: '1', tipoIngreso: '3' }
const ambiente = (account: FiscalAccountContext): Ambiente => (account.production ? '01' : '00')

function storeFiscal(input: Record<string, unknown>): StoreFiscal {
  return {
    tipoEstablecimiento: need(
      str(input.tipoEstablecimiento) || '02',
      'Establishment type',
      /^(01|02|04|07)$/,
      'is 01 (branch), 02 (head office), 04 (warehouse) or 07 (yard)',
    ),
    codEstable: need(
      str(input.codEstable).toUpperCase(),
      'Establishment code',
      /^[MBSP]\d{3}$/,
      'is M, B, S or P and 3 digits, e.g. M001',
    ),
    codEstableMH: need(
      str(input.codEstableMH).toUpperCase(),
      "Hacienda's establishment code",
      /^[A-Z0-9]{4}$/,
      'is 4 characters',
    ),
    codPuntoVenta: need(
      str(input.codPuntoVenta).toUpperCase() || 'P001',
      'Point-of-sale code',
      /^P\d{3}$/,
      'is P and 3 digits, e.g. P001',
    ),
    codPuntoVentaMH: need(
      str(input.codPuntoVentaMH).toUpperCase() || str(input.codEstableMH).toUpperCase(),
      "Hacienda's point-of-sale code",
      /^[A-Z0-9]{4}$/,
      'is 4 characters',
    ),
  }
}

function pointOfSale(sale: FiscalSale): PointOfSale {
  const store = sale.store.fiscal as Partial<StoreFiscal>
  if (!store.codEstable || !store.codEstableMH) {
    throw new FiscalError(
      `Set ${sale.store.name}'s establishment codes under Settings → Tax documents first`,
    )
  }
  const register = (sale.terminal?.fiscal ?? {}) as Partial<StoreFiscal>
  return {
    tipoEstablecimiento: store.tipoEstablecimiento ?? '02',
    codEstable: store.codEstable,
    codEstableMH: store.codEstableMH,
    codPuntoVenta: register.codPuntoVenta ?? store.codPuntoVenta ?? 'P001',
    codPuntoVentaMH: register.codPuntoVentaMH ?? store.codPuntoVentaMH ?? store.codEstableMH,
  }
}

/** Hacienda's payment code (CAT-017) for a payment. */
function paymentCode(p: FiscalSale['payments'][number]) {
  const set = str(p.fiscal?.code)
  if (set) return set
  if (p.method === 'CASH') return '01'
  if (p.method === 'CARD') return '03'
  if (p.method === 'CRYPTO') return '12'
  return '99'
}

function taxpayer(p: FiscalTaxProfile): Taxpayer {
  const nrc = digits(p.registration)
  if (!nrc) throw new FiscalError("A tax-credit invoice needs the buyer's NRC")
  return {
    nit: need(digits(p.taxId), "The buyer's NIT", NIT, 'is 9 or 14 digits'),
    nrc: need(nrc, "The buyer's NRC", NRC, 'is up to 8 digits'),
    nombre: p.legalName.slice(0, 250),
    nombreComercial: p.tradeName?.slice(0, 150) || null,
    codActividad: need(
      digits(p.activityCode),
      "The buyer's activity code",
      ACTIVITY,
      'is 5 or 6 digits (CAT-019)',
    ),
    descActividad: need(str(p.activity), "The buyer's activity").slice(0, 150),
    direccion: address(p.address, 'Buyer'),
    telefono: p.phone && PHONE.test(p.phone) ? p.phone : null,
    correo: p.email && EMAIL.test(p.email) ? p.email : null,
  }
}

// ── signing and sending ─────────────────────────────────────────────────────

interface Secrets {
  apiPassword?: string
  certificate?: string
  certificatePassword?: string
}

export function dteSv(options: DteSvOptions = {}): FiscalAdapter {
  const mock = options.mock ? mockHacienda() : null
  let mockKey: Promise<CryptoKey> | null = null

  async function signingKey(account: FiscalAccountContext) {
    if (mock) {
      mockKey ??= makeTestCertificate('00000000000000', 'mock').then((c) => c.privateKey)
      return mockKey
    }
    const s = (await account.secrets()) as Secrets
    if (!s.certificate || !s.certificatePassword) {
      throw new Error('Upload the signing certificate under Settings → Tax documents')
    }
    return (await readCertificate(s.certificate, s.certificatePassword)).privateKey
  }

  async function client(account: FiscalAccountContext) {
    const s = (await account.secrets()) as Secrets
    if (!mock && !s.apiPassword) throw new Error("Enter Hacienda's API password under Settings")
    return haciendaClient({
      ambiente: ambiente(account),
      credentials: { nit: config(account).issuer.nit, password: s.apiPassword ?? 'mock' },
      ...(mock ? { fetch: mock.fetch } : options.fetch ? { fetch: options.fetch } : {}),
      ...(options.userAgent ? { userAgent: options.userAgent } : {}),
      tokenCache: {
        get: async () => {
          const s = await account.session.get()
          return s ? { token: s.value, expiresAt: s.expiresAt } : null
        },
        set: (v) => account.session.set({ value: v.token, expiresAt: v.expiresAt }),
      },
    })
  }

  const transmissionOf = (r: Reception, signed: string): Transmission =>
    r.status === 'accepted'
      ? { status: 'ACCEPTED', stamp: r.stamp, signed, response: r }
      : {
          status: 'REJECTED',
          message: [r.code ? `${r.code} ${r.message}` : r.message, ...r.observations].join(' · '),
          signed,
          response: r,
        }

  /**
   * The answer to an invalidation: it can say that the document is invalidated already, or that
   * another one was invalidated.
   */
  const invalidationOutcome = (
    r: Reception,
    event: Parameters<typeof alreadyInvalidated>[1],
    signed: string,
  ): Transmission => {
    if (acceptedAnother(r, event)) {
      return {
        status: 'REJECTED',
        message: 'Hacienda accepted an invalidation, but its answer names another one',
        signed,
        response: r,
        alreadyInvalidated: 'unclear',
      }
    }
    const t = transmissionOf(r, signed)
    const already = alreadyInvalidated(r, event)
    return t.status === 'REJECTED' && already ? { ...t, alreadyInvalidated: already } : t
  }

  const identity = (doc: StoredDocument) =>
    (
      doc.document as {
        identificacion: {
          tipoDte: string
          version: number
          codigoGeneracion: string
          fecEmi: string
          ambiente: Ambiente
          numeroControl: string
        }
      }
    ).identificacion

  async function sign(document: unknown, account: FiscalAccountContext) {
    return signDocument(document, await signingKey(account))
  }

  const adapter: FiscalAdapter = {
    id: DTE_SV,
    label: 'El Salvador DTE (Ministerio de Hacienda)',
    kinds: DTE_KINDS,
    adjustmentKinds: ADJUSTMENT_KINDS,
    adjustable: ['sv:03'],
    forms: FORMS,

    async setup(settings, current) {
      const issuer = issuerOf(settings.issuer)
      const responsible = responsibleOf(settings.responsible)
      const itemType = Number(settings.itemType ?? 1)
      if (![1, 2, 3].includes(itemType)) throw new FiscalError('Item type is 1, 2 or 3')
      const unit = Number(settings.unit ?? 59)
      if (!Number.isInteger(unit) || unit < 1 || unit > 99)
        throw new FiscalError('Unit is 1 to 99 (CAT-014)')
      const r = (settings.renta ?? {}) as Record<string, unknown>
      const renta = {
        tipoOperacion: need(
          str(r.tipoOperacion) || '1',
          'Renta: type of operation',
          /^(1|2|3|4|12|13)$/,
        ),
        tipoIngreso: need(str(r.tipoIngreso) || '3', 'Renta: type of income', /^([1-9]|10|12|13)$/),
      }
      const secrets: Record<string, string> = {}
      if (str(settings.apiPassword)) secrets.apiPassword = str(settings.apiPassword)
      if (str(settings.certificate)) {
        const password = str(settings.certificatePassword)
        try {
          const cert = await readCertificate(str(settings.certificate), password)
          if (digits(cert.nit) !== issuer.nit) {
            throw new FiscalError(`The certificate is for NIT ${cert.nit}, not ${issuer.nit}`)
          }
        } catch (error) {
          if (error instanceof CertificateError) throw new FiscalError(error.message)
          throw error
        }
        secrets.certificate = str(settings.certificate)
        secrets.certificatePassword = password
      }
      if (!current && !mock && (!secrets.apiPassword || !secrets.certificate)) {
        throw new FiscalError("Hacienda's API password and the signing certificate are required")
      }
      return {
        config: {
          issuer,
          responsible,
          itemType,
          unit,
          renta,
        } satisfies Config as unknown as Record<string, unknown>,
        ...(Object.keys(secrets).length ? { secrets } : {}),
        production: settings.production === true,
      }
    },

    async check(account) {
      await signingKey(account)
      try {
        await (await client(account)).checkCredentials()
      } catch (error) {
        if (error instanceof HaciendaUnreachable)
          throw new Error("Hacienda didn't answer; try again shortly")
        throw error
      }
    },

    storeSettings: (input) => storeFiscal(input) as unknown as Record<string, unknown>,
    terminalSettings(input) {
      const out: Record<string, unknown> = {}
      if (str(input.codPuntoVenta)) {
        out.codPuntoVenta = need(
          str(input.codPuntoVenta).toUpperCase(),
          'Point-of-sale code',
          /^P\d{3}$/,
          'is P and 3 digits, e.g. P002',
        )
      }
      if (str(input.codPuntoVentaMH)) {
        out.codPuntoVentaMH = need(
          str(input.codPuntoVentaMH).toUpperCase(),
          "Hacienda's point-of-sale code",
          /^[A-Z0-9]{4}$/,
          'is 4 characters',
        )
      }
      return out
    },
    paymentTypeSettings(input) {
      if (!str(input.code)) return {}
      return {
        code: need(
          str(input.code),
          'Payment code',
          /^(0[1-5]|0[89]|1[1-4]|99)$/,
          'is a CAT-017 code, e.g. 02 (debit card), 03 (credit card), 05 (transfer)',
        ),
      }
    },
    validateTaxProfile(profile) {
      // Only tax-credit invoices use tax profiles: they need everything Hacienda asks for.
      taxpayer(profile)
    },

    async issue(sale, account, ctx) {
      const c = config(account)
      const pos = pointOfSale(sale)
      const type = sale.taxProfile ? '03' : '01'
      const number =
        ctx.identity?.number ??
        controlNumber(
          type,
          pos,
          await ctx.sequence(`${type}:${pos.codEstable}${pos.codPuntoVenta}`),
        )
      const header = {
        ambiente: ambiente(account),
        numeroControl: number,
        codigoGeneracion: ctx.identity?.externalId ?? generationCode(),
        issuedAt: ctx.at,
      }
      const lines: SaleLine[] = sale.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        grossMinor: l.grossMinor,
        discountMinor: l.discountMinor,
        taxMinor: l.taxMinor,
        taxRateBps: l.taxRateBps,
        itemType: c.itemType,
        unit: c.unit,
        code: l.sku,
      }))
      const docSale = {
        issuer: c.issuer,
        pointOfSale: pos,
        lines,
        payments: sale.payments.map((p) => ({
          code: paymentCode(p),
          amountMinor: p.amountMinor,
          reference: p.reference,
        })),
      }
      let document: unknown
      try {
        if (sale.taxProfile) {
          document = taxCreditInvoice(header, docSale, taxpayer(sale.taxProfile))
        } else {
          const consumer: Consumer | null = sale.customer
            ? {
                nombre: sale.customer.name,
                correo:
                  sale.customer.email && EMAIL.test(sale.customer.email)
                    ? sale.customer.email
                    : null,
              }
            : null
          document = consumerInvoice(header, docSale, consumer)
        }
      } catch (error) {
        if (error instanceof DocumentError) throw new FiscalError(error.message)
        throw error
      }
      return {
        kind: `sv:${type}`,
        number,
        externalId: header.codigoGeneracion,
        document,
        qrUrl: lookupUrl(header.ambiente, header.codigoGeneracion, header.issuedAt),
        meta: { pointOfSale: pos },
      }
    },

    async sign(doc, account) {
      return sign(doc.document, account)
    },

    downloads(doc) {
      const code = doc.externalId
      const document = doc.document as {
        identificacion: {
          ambiente: string
          version: number
          tipoDte?: string
          codigoGeneracion: string
        }
        emisor: { nit: string }
      }
      const files = [
        {
          // The document as Hacienda's schema describes it.
          filename: `${code}.json`,
          contentType: 'application/json',
          body: `${JSON.stringify(doc.document, null, 2)}\n`,
        },
      ]
      if (doc.signed) {
        const id = document.identificacion
        const body =
          doc.kind === 'sv:contingency'
            ? { nit: document.emisor.nit, documento: doc.signed }
            : doc.kind === 'sv:invalidation'
              ? { ambiente: id.ambiente, idEnvio: 1, version: id.version, documento: doc.signed }
              : {
                  ambiente: id.ambiente,
                  idEnvio: 1,
                  version: id.version,
                  tipoDte: id.tipoDte,
                  documento: doc.signed,
                  codigoGeneracion: id.codigoGeneracion,
                }
        files.push(
          {
            // Signed, as customers receive it (with the stamp once accepted).
            filename: `${code}-firmado.json`,
            contentType: 'application/json',
            body: `${JSON.stringify(
              {
                ...(doc.document as object),
                firmaElectronica: doc.signed,
                ...(doc.stamp ? { selloRecibido: doc.stamp } : {}),
              },
              null,
              2,
            )}\n`,
          },
          {
            // The body for Hacienda's API (recepciondte, anulardte or contingencia).
            filename: `${code}-transmision.json`,
            contentType: 'application/json',
            body: `${JSON.stringify(body, null, 2)}\n`,
          },
        )
      }
      return files
    },

    async attachments(doc) {
      const id = identity(doc)
      return [
        {
          // The printable copy (representación gráfica), with the QR code.
          filename: `${doc.externalId}.pdf`,
          contentType: 'application/pdf',
          content: await representation(doc.document, {
            stamp: doc.stamp,
            lookupUrl: lookupUrl(id.ambiente, id.codigoGeneracion, doc.issuedAt),
          }),
        },
        {
          // The DTE itself: the document, its signature and Hacienda's stamp.
          filename: `${doc.externalId}.json`,
          contentType: 'application/json',
          content: `${JSON.stringify(
            {
              ...(doc.document as object),
              ...(doc.signed ? { firmaElectronica: doc.signed } : {}),
              ...(doc.stamp ? { selloRecibido: doc.stamp } : {}),
            },
            null,
            2,
          )}\n`,
        },
      ]
    },

    parseResponse(response, doc) {
      const raw = typeof response === 'string' ? JSON.parse(response) : response
      if (!raw || typeof raw !== 'object' || !('estado' in raw)) {
        throw new Error('That isn\'t Hacienda\'s answer (it has no "estado")')
      }
      const r = raw as {
        estado?: string
        codigoGeneracion?: string | null
        selloRecibido?: string | null
      }
      if (r.codigoGeneracion && r.codigoGeneracion.trim().toUpperCase() !== doc.externalId) {
        throw new Error("Hacienda's answer is for another document (its codigoGeneracion differs)")
      }
      // Contingency events answer RECIBIDO; documents and invalidations PROCESADO.
      const invalidation = doc.kind === 'sv:invalidation'
      if (r.estado === 'RECIBIDO' && r.selloRecibido && !invalidation) {
        return {
          status: 'ACCEPTED',
          stamp: r.selloRecibido,
          signed: doc.signed ?? '',
          response: raw,
        }
      }
      const answer = reception({
        ...r,
        ...(r.estado === 'RECIBIDO' ? { estado: 'PROCESADO' } : {}),
      })
      return invalidation
        ? invalidationOutcome(
            answer,
            doc.document as Parameters<typeof alreadyInvalidated>[1],
            doc.signed ?? '',
          )
        : transmissionOf(answer, doc.signed ?? '')
    },

    exports: {
      'ventas-contribuyentes': {
        label: 'F-07 annex 1: sales to taxpayers',
        run: (docs, month, account) => ({
          filename: `anexo1_${month.replace('-', '')}.csv`,
          contentType: 'text/csv; charset=windows-1252',
          body: windows1252(taxpayerSales(docs, month, rentaOf(account))),
        }),
      },
      'ventas-consumidor-final': {
        label: 'F-07 annex 2: sales to consumers',
        run: (docs, month, account) => ({
          filename: `anexo2_${month.replace('-', '')}.csv`,
          contentType: 'text/csv; charset=windows-1252',
          body: windows1252(consumerSales(docs, month, rentaOf(account))),
        }),
      },
      'documentos-anulados': {
        label: 'F-07: voided documents',
        run: (docs, month) => ({
          filename: `anulados_${month.replace('-', '')}.csv`,
          contentType: 'text/csv; charset=windows-1252',
          body: windows1252(voidedDocuments(docs, month)),
        }),
      },
    },

    testRequirements: [
      { kind: 'sv:01', label: 'Facturas', count: 90 },
      { kind: 'sv:03', label: 'Comprobantes de crédito fiscal', count: 75 },
      { kind: 'sv:invalidation', label: 'Invalidaciones', count: 5 },
      { kind: 'sv:contingency', label: 'Eventos de contingencia', count: 5 },
    ],

    async adjust(original, request, sale, account, ctx) {
      if (original.kind !== 'sv:03') {
        throw new FiscalError(
          'Credit and debit notes only adjust tax-credit invoices (comprobantes de crédito fiscal)',
        )
      }
      if (!sale.taxProfile) throw new FiscalError("The invoice's buyer is missing")
      const c = config(account)
      const pos = (original.meta.pointOfSale ?? null) as PointOfSale | null
      if (!pos) throw new FiscalError("The invoice's establishment codes are missing")
      const type = request.direction === 'credit' ? '05' : '06'
      const inv = original.document as {
        identificacion: { tipoDte: string; codigoGeneracion: string }
        resumen: { totalGravada: number; totalExenta: number }
      }
      // Taxed like the invoice: its taxed share carries IVA.
      const taxedShare =
        inv.resumen.totalGravada / (inv.resumen.totalGravada + inv.resumen.totalExenta || 1)
      const taxedGross = Math.round(request.amountMinor * taxedShare)
      const lines: SaleLine[] = [
        ...(taxedGross > 0
          ? [
              {
                description: request.description,
                quantity: 1,
                grossMinor: taxedGross,
                taxMinor: Math.round((taxedGross * IVA_BPS) / (10_000 + IVA_BPS)),
                taxRateBps: IVA_BPS,
                itemType: c.itemType,
                unit: c.unit,
              },
            ]
          : []),
        ...(request.amountMinor - taxedGross > 0
          ? [
              {
                description: request.description,
                quantity: 1,
                grossMinor: request.amountMinor - taxedGross,
                taxMinor: 0,
                taxRateBps: 0,
                itemType: c.itemType,
                unit: c.unit,
              },
            ]
          : []),
      ]
      const header = {
        ambiente: ambiente(account),
        numeroControl: controlNumber(
          type,
          pos,
          await ctx.sequence(`${type}:${pos.codEstable}${pos.codPuntoVenta}`),
        ),
        codigoGeneracion: generationCode(),
        issuedAt: ctx.at,
      }
      let document: unknown
      try {
        document = adjustmentNote(
          type,
          header,
          { issuer: c.issuer, pointOfSale: pos, lines, payments: [] },
          taxpayer(sale.taxProfile),
          {
            tipoDte: inv.identificacion.tipoDte,
            codigoGeneracion: inv.identificacion.codigoGeneracion,
            issuedAt: original.issuedAt,
          },
        )
      } catch (error) {
        if (error instanceof DocumentError) throw new FiscalError(error.message)
        throw error
      }
      return {
        kind: `sv:${type}`,
        number: header.numeroControl,
        externalId: header.codigoGeneracion,
        document,
        qrUrl: lookupUrl(header.ambiente, header.codigoGeneracion, header.issuedAt),
        meta: { pointOfSale: pos },
      }
    },

    async transmit(doc, account) {
      const id = identity(doc)
      const signed = await sign(doc.document, account)
      try {
        const r = await (await client(account)).submit({
          tipoDte: id.tipoDte,
          version: id.version,
          codigoGeneracion: id.codigoGeneracion,
          signed,
        })
        return transmissionOf(r, signed)
      } catch (error) {
        if (error instanceof HaciendaUnreachable) {
          return { status: 'UNREACHABLE', message: error.message, signed }
        }
        throw error
      }
    },

    async invalidate(doc, request, account) {
      const c = config(account)
      const id = identity(doc)
      const original = doc.document as {
        receptor: Record<string, string | null> | null
      }
      const r = original.receptor
      const receptor = r
        ? 'nit' in r
          ? {
              tipoDocumento: '36',
              numDocumento: r.nit ?? null,
              nombre: r.nombre ?? null,
              telefono: r.telefono ?? null,
              correo: r.correo ?? null,
            }
          : {
              tipoDocumento: r.tipoDocumento ?? null,
              numDocumento: r.numDocumento ?? null,
              nombre: r.nombre ?? null,
              telefono: r.telefono ?? null,
              correo: r.correo ?? null,
            }
        : null
      if (!doc.stamp) throw new FiscalError('Only stamped documents can be invalidated')
      const pos = (doc.meta.pointOfSale ?? null) as PointOfSale | null
      if (!pos) throw new FiscalError("The document's establishment codes are missing")
      const event = invalidationEvent({
        ambiente: id.ambiente,
        codigoGeneracion: generationCode(),
        at: request.at,
        issuer: c.issuer,
        pointOfSale: pos,
        original: {
          tipoDte: id.tipoDte,
          codigoGeneracion: id.codigoGeneracion,
          selloRecibido: doc.stamp,
          numeroControl: id.numeroControl,
          issuedAt: doc.issuedAt,
          receptor,
        },
        reason: request.reason === 'rescinded' ? 2 : request.reason === 'error' ? 1 : 3,
        replacementCode: request.replacement?.externalId ?? null,
        note: request.note,
        responsible: c.responsible,
      })
      const signed = await sign(event, account)
      const issued = {
        kind: 'sv:invalidation',
        number: null,
        externalId: event.identificacion.codigoGeneracion,
        document: event,
        qrUrl: null,
        meta: { pointOfSale: pos },
      }
      // Manual transmission: signed, to send by hand.
      if (request.send === false) {
        return { event: issued, transmission: { status: 'NOT_SENT' as const, signed } }
      }
      try {
        return {
          event: issued,
          transmission: invalidationOutcome(
            await (await client(account)).invalidate(signed),
            event,
            signed,
          ),
        }
      } catch (error) {
        if (error instanceof HaciendaUnreachable) {
          return {
            event: issued,
            transmission: { status: 'UNREACHABLE', message: error.message, signed },
          }
        }
        throw error
      }
    },

    contingency: {
      reportWithinHours: 24,
      async defer(doc) {
        const d = structuredClone(doc.document) as { identificacion: Record<string, unknown> }
        // Hacienda didn't answer: CAT-005 type 1, "No disponibilidad de sistema del MH".
        d.identificacion.tipoModelo = 2
        d.identificacion.tipoOperacion = 2
        d.identificacion.tipoContingencia = 1
        d.identificacion.motivoContin = null
        return { document: d }
      },
      async report(docs, period, account) {
        const c = config(account)
        const pos = (docs[0]?.meta.pointOfSale ?? null) as PointOfSale | null
        if (!pos) throw new FiscalError("The documents' establishment codes are missing")
        const event = contingencyEvent({
          ambiente: ambiente(account),
          codigoGeneracion: generationCode(),
          at: new Date(),
          issuer: c.issuer,
          pointOfSale: pos,
          responsible: c.responsible,
          documents: docs.map((d) => ({
            tipoDte: identity(d).tipoDte,
            codigoGeneracion: d.externalId,
          })),
          from: period.from,
          to: period.to,
          type: 1,
          reason: null,
        })
        const signed = await sign(event, account)
        const issued = {
          kind: 'sv:contingency',
          number: null,
          externalId: event.identificacion.codigoGeneracion,
          document: event,
          qrUrl: null,
        }
        try {
          return {
            event: issued,
            transmission: transmissionOf(await (await client(account)).contingency(signed), signed),
          }
        } catch (error) {
          if (error instanceof HaciendaUnreachable) {
            return {
              event: issued,
              transmission: { status: 'UNREACHABLE', message: error.message, signed },
            }
          }
          throw error
        }
      },
      async send(docs, account) {
        const signed: Record<string, string> = {}
        for (const d of docs) signed[d.id] = await sign(d.document, account)
        const batch = await (await client(account)).sendBatch(
          docs.map((d) => signed[d.id] as string),
        )
        return { batch, signed }
      },
      async results(batch, account) {
        const results = await (await client(account)).batchResult(batch)
        if (!results) return null
        const out: Record<string, Transmission> = {}
        for (const r of results) {
          if (r.codigoGeneracion) out[r.codigoGeneracion] = transmissionOf(r, '')
        }
        return out
      },
    },

    receipt(doc) {
      const id = identity(doc)
      const { date, time } = salvadorDateTime(doc.issuedAt)
      const status =
        doc.status === 'ACCEPTED'
          ? (doc.stamp ?? '')
          : doc.status === 'CONTINGENCY'
            ? 'Pendiente (contingencia)'
            : doc.status === 'REJECTED'
              ? 'Rechazado'
              : doc.status === 'CLOSED'
                ? 'Cerrado (prueba)'
                : 'Pendiente'
      return {
        lines: [
          { label: 'Número de control', value: id.numeroControl },
          { label: 'Código de generación', value: id.codigoGeneracion },
          { label: 'Sello de recepción', value: status },
          { label: 'Fecha y hora', value: `${date} ${time}` },
        ],
        qrUrl: lookupUrl(id.ambiente, id.codigoGeneracion, doc.issuedAt),
      }
    },
  }
  return adapter
}

export type { HaciendaError }
