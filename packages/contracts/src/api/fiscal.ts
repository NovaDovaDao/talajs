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
    /** The authority's acceptance stamp. */
    stamp: z.string().nullable(),
    /** The public lookup link, for the receipt's QR code. */
    qrUrl: z.string().nullable(),
    /** A replacement's original, or an event's document. */
    relatedId: Id.nullable(),
    issuedAt: Timestamp,
    acceptedAt: Timestamp.nullable(),
    lastError: z.string().nullable(),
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
