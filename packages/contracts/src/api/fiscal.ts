import { z } from 'zod'
import { Id } from '../ids.js'
import { Timestamp } from './common.js'

/**
 * Official tax documents for sales (electronic invoices), through the deployment's fiscal
 * adapter. The account holds the business's connection to its tax authority; each completed
 * sale gets a document, sent in the background.
 */
export const FiscalDocumentStatus = z.enum([
  'PENDING',
  'ACCEPTED',
  'REJECTED',
  'CONTINGENCY',
  'VOIDED',
  /** Signed, waiting to be sent to the authority by hand (manual transmission). */
  'MANUAL',
  /**
   * A test document that was still waiting when the account changed to production. Final: it stays
   * in the history and is never sent.
   */
  'CLOSED',
])
export type FiscalDocumentStatus = z.infer<typeof FiscalDocumentStatus>

/** A setting the adapter asks for; the admin and register render these. */
export const FiscalField = z
  .object({
    /** Where the value goes: a dot path, e.g. `issuer.nit`. */
    key: z.string(),
    label: z.string(),
    type: z.enum(['text', 'secret', 'file', 'select', 'boolean', 'number', 'email']),
    required: z.boolean().optional(),
    options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
    help: z.string().optional(),
    placeholder: z.string().optional(),
    section: z.string().optional(),
  })
  .meta({ id: 'FiscalField' })
export type FiscalField = z.infer<typeof FiscalField>

export const FiscalAccount = z
  .object({
    adapter: z.string(),
    label: z.string(),
    /** The document types this adapter issues. */
    kinds: z.array(z.object({ kind: z.string(), name: z.string() })),
    exports: z.array(z.object({ id: z.string(), label: z.string() })),
    /** The fields for the account, stores, registers, payment types and buyers' tax details. */
    forms: z.object({
      account: z.array(FiscalField),
      store: z.array(FiscalField),
      terminal: z.array(FiscalField),
      paymentType: z.array(FiscalField),
      taxProfile: z.array(FiscalField),
    }),
    status: z.enum(['NOT_SET_UP', 'ACTIVE', 'DISABLED']),
    /** Documents go to the authority's production system (otherwise its test one). */
    production: z.boolean(),
    /** The adapter's public settings; never secrets. */
    config: z.record(z.string(), z.unknown()),
    hasSecrets: z.boolean(),
    /**
     * `automatic`: documents are sent as they're issued. `manual`: they're signed and wait (status
     * `MANUAL`) for someone to send them by hand and record the result. Set it with
     * `PUT /fiscal` (`transmission`).
     */
    transmission: z.enum(['automatic', 'manual']),
    /** Test environment only: until then, the authority is treated as unreachable. */
    outageUntil: Timestamp.nullable(),
    /** In the test environment: what the authority requires before production, and how far. */
    testProgress: z.array(
      z.object({
        kind: z.string(),
        label: z.string(),
        required: z.number().int(),
        accepted: z.number().int(),
      }),
    ),
    /** Documents of the account's environment waiting to be sent by hand. */
    manualCount: z.number().int(),
    /**
     * Test documents that aren't sent yet (`PENDING`, `MANUAL` or `CONTINGENCY`): changing the
     * account to production closes them. Always 0 in production.
     */
    waitingTestDocuments: z.number().int(),
    /** Only in the answer of `PUT /fiscal`: the test documents that this change closed. */
    closedTestDocuments: z.number().int().optional(),
  })
  .meta({ id: 'FiscalAccount' })
export type FiscalAccount = z.infer<typeof FiscalAccount>

/** Settings for the adapter's `setup`: its fields, secrets included (stored encrypted). */
export const SetupFiscalAccount = z
  .record(z.string(), z.unknown())
  .meta({ id: 'SetupFiscalAccount' })

export const FiscalCheck = z
  .object({ ok: z.boolean(), message: z.string().nullable() })
  .meta({ id: 'FiscalCheck' })

export const ReceiptLine = z.object({ label: z.string(), value: z.string() })

export const FiscalDocument = z
  .object({
    id: Id,
    orderId: Id.nullable(),
    storeId: Id,
    kind: z.string(),
    /** The document type's name, e.g. "Factura". */
    label: z.string(),
    number: z.string().nullable(),
    /** The authority's identifier. */
    externalId: z.string(),
    status: FiscalDocumentStatus,
    /** Issued for the authority's production system (otherwise its test one). Never changes. */
    production: z.boolean(),
    /** The authority's acceptance stamp. */
    stamp: z.string().nullable(),
    /** The public lookup link, for the receipt's QR code. */
    qrUrl: z.string().nullable(),
    /** A replacement's original, or an event's document. */
    relatedId: Id.nullable(),
    issuedAt: Timestamp,
    acceptedAt: Timestamp.nullable(),
    lastError: z.string().nullable(),
    /** Takes credit and debit notes (`POST /fiscal-documents/{id}/adjust`). */
    adjustable: z.boolean(),
    /** What the receipt shows for it. */
    receipt: z.array(ReceiptLine),
  })
  .meta({ id: 'FiscalDocument' })
export type FiscalDocument = z.infer<typeof FiscalDocument>

export const FiscalDocumentDetail = FiscalDocument.extend({
  /** The document as built, and as signed and sent. */
  document: z.unknown(),
  signed: z.string().nullable(),
  /** The authority's last answer. */
  response: z.unknown(),
}).meta({ id: 'FiscalDocumentDetail' })

export const FiscalDocumentQuery = z.object({
  orderId: Id.optional(),
  /** Comma-separated ids: events about these documents (invalidations), and replacements. */
  relatedId: z
    .string()
    .max(2000)
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => x.trim()) : undefined))
    .pipe(z.array(Id).max(50).optional()),
  status: FiscalDocumentStatus.optional(),
  kind: z.string().max(50).optional(),
})

export const ResendFiscalDocument = z
  .object({
    /** Change the buyer's tax details first (null: make it a consumer invoice). */
    taxProfileId: Id.nullable().optional(),
  })
  .meta({ id: 'ResendFiscalDocument' })

export const ReissueFiscalDocument = z
  .object({
    taxProfileId: Id.nullable().optional(),
    note: z.string().trim().min(1).max(200).optional(),
  })
  .meta({ id: 'ReissueFiscalDocument' })

export const InvalidateFiscalDocument = z
  .object({ note: z.string().trim().min(1).max(200).optional() })
  .meta({ id: 'InvalidateFiscalDocument' })

export const FiscalExportQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM'),
  storeId: Id.optional(),
})

// ── customers' tax details ───────────────────────────────────────────────────

const Text = (max: number) => z.string().trim().min(1).max(max)

const taxProfileFields = {
  customerId: Id.nullable().optional(),
  /** Tax identification number (e.g. NIT). */
  taxId: Text(30),
  /** VAT registration number, where separate (e.g. NRC). */
  registration: Text(20).nullable().optional(),
  legalName: Text(250),
  tradeName: Text(150).nullable().optional(),
  activityCode: Text(10).nullable().optional(),
  activity: Text(150).nullable().optional(),
  /** `line` plus the adapter's codes, e.g. `{ line, department, municipality, district }`. */
  address: z.record(z.string(), z.unknown()).default({}),
  email: z.email().max(100).nullable().optional(),
  phone: Text(30).nullable().optional(),
}

export const TaxProfile = z
  .object({
    id: Id,
    customerId: Id.nullable(),
    taxId: z.string(),
    registration: z.string().nullable(),
    legalName: z.string(),
    tradeName: z.string().nullable(),
    activityCode: z.string().nullable(),
    activity: z.string().nullable(),
    address: z.record(z.string(), z.unknown()),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'TaxProfile' })
export type TaxProfile = z.infer<typeof TaxProfile>

export const CreateTaxProfile = z.strictObject(taxProfileFields).meta({ id: 'CreateTaxProfile' })
export type CreateTaxProfile = z.infer<typeof CreateTaxProfile>

export const UpdateTaxProfile = z
  .strictObject({
    ...taxProfileFields,
    taxId: taxProfileFields.taxId.optional(),
    legalName: taxProfileFields.legalName.optional(),
    address: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'UpdateTaxProfile' })
export type UpdateTaxProfile = z.infer<typeof UpdateTaxProfile>

/** Search by tax id or name, e.g. `?q=0614`. */
export const TaxProfileQuery = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  customerId: Id.optional(),
})

/**
 * The authority's answer to a document sent by hand: its acceptance stamp, or a rejection with
 * the reasons. `response` is the authority's answer as JSON, when the adapter can read it.
 */
export const RecordFiscalResult = z
  .object({
    stamp: z.string().trim().min(1).max(200).optional(),
    rejected: z.boolean().optional(),
    message: z.string().trim().min(1).max(2000).optional(),
    response: z.unknown().optional(),
  })
  .meta({ id: 'RecordFiscalResult' })
export type RecordFiscalResult = z.infer<typeof RecordFiscalResult>

/** Test environment only: treat the authority as down for this long (0 ends it). */
export const SimulateOutage = z
  .object({
    minutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60),
  })
  .meta({ id: 'SimulateOutage' })

export const FiscalDownloadQuery = z.object({
  /** Which files: `all` (default) as a zip, or one by name. */
  file: z.string().min(1).max(200).optional(),
})

/** Download several documents' files as one zip. */
export const FiscalBundleQuery = z.object({
  status: FiscalDocumentStatus.default('MANUAL'),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  kind: z.string().max(50).optional(),
})

/** A credit note (part of the sale refunded, a price lowered) or a debit note (a price raised). */
export const AdjustFiscalDocument = z
  .object({
    direction: z.enum(['credit', 'debit']),
    /** Tax included. */
    amountMinor: z.number().int().min(1),
    description: z.string().trim().min(1).max(200),
  })
  .meta({ id: 'AdjustFiscalDocument' })
