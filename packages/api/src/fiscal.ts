/**
 * A tax authority's official documents for sales (electronic invoices), through a fiscal adapter
 * such as `@talajs/dte-sv` (El Salvador). One adapter per deployment; each business connects its
 * own account under Settings.
 *
 * How Tala uses it:
 * 1. **A sale completes**: in the same transaction, `issue` builds its document (no network),
 *    with an official number from `ctx.sequence`. A completed sale always has its document.
 * 2. **In the background** (the events queue, then the sweep): `transmit` signs and sends it.
 *    Accepted documents get the authority's stamp; rejected ones go to the review queue; when
 *    the authority can't be reached, the document is `defer`red and later reported and sent
 *    through `contingency`.
 * 3. **Fixes**: a rejected document is rebuilt with the same identity and sent again; an
 *    accepted one is replaced (`issue` again) and then `invalidate`d.
 *
 * Adapters own the authority's formats, numbering, signing and API; Tala owns when things
 * happen, storage, retries, review items and the admin.
 *
 * **Test and production.** An account is in one environment (`account.production`), and a document
 * belongs for good to the one it was issued in. Every stored document an adapter gets, in any
 * method that also gets an account, is in that account's environment: Tala checks it before the
 * call, so adapters don't have to.
 */
export interface FiscalAdapter {
  /** Stored as `fiscal_account.adapter`, and prefixes document kinds, e.g. `"dte-sv"`. */
  readonly id: string
  /** Shown in the admin, e.g. "El Salvador DTE (Ministerio de Hacienda)". */
  readonly label: string
  /**
   * The language of the authority's documents and of the `receipt` labels (BCP 47, e.g. `"es"`). The
   * customer's page and the receipt use it first, where Tala has their texts. Default: English.
   */
  readonly language?: string
  /** Document kinds this adapter issues, by kind, with their names, e.g. `{ "sv:01": "Factura" }`. */
  readonly kinds: Readonly<Record<string, string>>
  /**
   * Kinds that adjust an issued document instead of documenting a sale, e.g.
   * `{ "sv:05": "Nota de crédito" }`. They're sent like sale documents but never stand for the
   * order on receipts.
   */
  readonly adjustmentKinds?: Readonly<Record<string, string>>
  /** The invoice kinds `adjust` takes, e.g. `["sv:03"]`. */
  readonly adjustable?: readonly string[]
  /**
   * Issue a note adjusting an accepted document: a credit (part of the sale refunded, a price
   * lowered) or a debit (a price raised). Throw `FiscalError` when the document's kind can't be
   * adjusted this way. Like `issue`, no network.
   */
  adjust?(
    original: StoredDocument,
    request: AdjustmentRequest,
    sale: FiscalSale,
    account: FiscalAccountContext,
    ctx: IssueContext,
  ): Promise<IssuedDocument>
  /** How the admin and register ask for each setting: they render these fields. */
  readonly forms: FiscalForms

  /**
   * Connect or update a business's account: check the settings (and the authority's sign-in,
   * when it can), return the public settings and the secrets to keep encrypted.
   * `settings.production` is the environment asked for; when the request doesn't say, Tala fills in
   * the account's current one.
   */
  setup(
    settings: Record<string, unknown>,
    current: FiscalAccountContext | null,
  ): Promise<FiscalSetup>
  /** Check the account against the authority now (signs in, reads the certificate). */
  check?(account: FiscalAccountContext): Promise<void>

  /** Validate and normalize a store's settings (e.g. establishment codes); throw to refuse. */
  storeSettings?(input: Record<string, unknown>): Record<string, unknown>
  /** Validate a register's settings (e.g. its point-of-sale code). */
  terminalSettings?(input: Record<string, unknown>): Record<string, unknown>
  /** Validate a payment type's settings (e.g. the authority's payment code). */
  paymentTypeSettings?(input: Record<string, unknown>): Record<string, unknown>
  /** Validate a customer's tax details for business invoices; throw to refuse. */
  validateTaxProfile?(profile: FiscalTaxProfile): void

  /** Build a sale's document. No network: it runs inside the sale's transaction. */
  issue(sale: FiscalSale, account: FiscalAccountContext, ctx: IssueContext): Promise<IssuedDocument>
  /**
   * Sign and send a document. Return `UNREACHABLE` when the authority didn't answer (the
   * document goes into contingency); throw for anything else that should be retried later
   * (e.g. the business's credentials were refused).
   */
  transmit(document: StoredDocument, account: FiscalAccountContext): Promise<Transmission>
  /**
   * Sign a document (or event) without sending it, for manual transmission: the business sends
   * it to the authority by hand and records the result.
   */
  sign(document: StoredDocument, account: FiscalAccountContext): Promise<string>
  /**
   * The files to send by hand, e.g. the signed request for the authority's API and the plain
   * document for its portal. Default: the document as JSON.
   */
  downloads?(document: StoredDocument): FiscalFile[]
  /**
   * Files the customer gets, with an emailed receipt or from the document's page, e.g. its
   * printable PDF and its signed JSON. Called once the document is accepted (or, for the email,
   * issued in contingency).
   *
   * It must work from the document alone, without secrets: on the page nobody is signed in, so
   * `account.secrets()` rejects and there is no session. There, `account.production` is the
   * document's own environment.
   */
  attachments?(document: StoredDocument, account: FiscalAccountContext): Promise<FiscalAttachment[]>
  /**
   * Read the authority's answer, pasted by someone who sent a document by hand, into an outcome.
   * Throw if it isn't one. Without it, results are recorded from a stamp or a message.
   */
  parseResponse?(response: unknown, document: StoredDocument): Transmission
  /**
   * What the authority's test stage requires before production, by kind: e.g. 90 consumer
   * invoices accepted. Tala shows progress while the account is in test.
   */
  testRequirements?: { kind: string; label: string; count: number }[]
  /**
   * Invalidate an accepted document at the authority, optionally naming its replacement (in the
   * same environment). With
   * `send: false` (manual transmission), only build and sign the event: return `NOT_SENT`.
   */
  invalidate(
    document: StoredDocument,
    request: InvalidationRequest & { send?: boolean },
    account: FiscalAccountContext,
  ): Promise<{ event: IssuedDocument; transmission: Transmission }>
  /** The authority can't be reached: work offline, report later. */
  contingency?: ContingencyAdapter
  /**
   * What a receipt shows for the document: labelled lines, and the QR code's link. The document's
   * public page shows them too, so never put the customer's data, the items or the amounts here.
   */
  receipt(document: StoredDocument): {
    lines: { label: string; value: string }[]
    qrUrl: string | null
  }
  /** Exports for the business's tax returns, e.g. monthly sales books. */
  exports?: Record<string, FiscalExport>
}

export interface ContingencyAdapter {
  /** Rebuild a document that couldn't be sent, marked as issued in contingency (same identity). */
  defer(document: StoredDocument, account: FiscalAccountContext): Promise<{ document: unknown }>
  /** Report the documents issued while offline; an accepted report allows sending them. */
  report(
    documents: StoredDocument[],
    period: { from: Date; to: Date },
    account: FiscalAccountContext,
  ): Promise<{ event: IssuedDocument; transmission: Transmission }>
  /** Send reported documents (signs them); returns a batch reference and what was signed. */
  send(
    documents: StoredDocument[],
    account: FiscalAccountContext,
  ): Promise<{ batch: string; signed: Record<string, string> }>
  /**
   * A batch's outcome per document (by `externalId`), or null while still processing. The batch was
   * sent in the account's environment.
   */
  results(
    batch: string,
    account: FiscalAccountContext,
  ): Promise<Record<string, Transmission> | null>
  /** Hours the business has to report after the authority is back. */
  reportWithinHours?: number
}

export interface FiscalForms {
  /** The account's settings (`setup`); `secret` and `file` fields are never shown again. */
  account: FiscalField[]
  store?: FiscalField[]
  terminal?: FiscalField[]
  paymentType?: FiscalField[]
  /**
   * A buyer's tax details, for business invoices. Keys are the tax profile's fields (`taxId`,
   * `registration`, `legalName`, `tradeName`, `activityCode`, `activity`, `email`, `phone`) or
   * `address.<key>` (`address.line` for the street address).
   */
  taxProfile?: FiscalField[]
}

export interface FiscalField {
  /** Where the value goes: a dot path, e.g. `issuer.nit`. */
  key: string
  label: string
  type: 'text' | 'secret' | 'file' | 'select' | 'boolean' | 'number' | 'email'
  required?: boolean
  options?: { value: string; label: string }[]
  help?: string
  placeholder?: string
  /** Fields with the same section are shown together under this heading. */
  section?: string
}

export interface FiscalExport {
  label: string
  /**
   * A file for a month (`YYYY-MM`), from the documents and events issued around it in the
   * account's environment (accepted and invalidated; the adapter picks the month's by its own
   * dates). Text, or bytes for files in another encoding.
   */
  run(
    documents: StoredDocument[],
    month: string,
    account: FiscalAccountContext,
  ): { filename: string; contentType: string; body: string | Uint8Array<ArrayBuffer> }
}

export interface FiscalSetup {
  config: Record<string, unknown>
  /** Stored encrypted (as JSON). Omit to keep the current ones. */
  secrets?: Record<string, string>
  production: boolean
}

export interface FiscalAccountContext {
  tenantId: string
  production: boolean
  /** Public settings from `setup`. */
  config: Record<string, unknown>
  /** The decrypted secrets from `setup`. */
  secrets(): Promise<Record<string, string>>
  /** A sign-in to the authority, kept (encrypted) between requests. */
  session: {
    get(): Promise<{ value: string; expiresAt: number } | null>
    set(value: { value: string; expiresAt: number }): Promise<void>
  }
}

export interface IssueContext {
  /**
   * The next number in a sequence the adapter names (e.g. per type and point of sale). Each
   * environment has its own counter behind the same key, so test sales never take a production
   * number. A key can't start with `@test/`.
   */
  sequence(key: string): Promise<number>
  /** Rebuilding a rejected document: keep its identity instead of taking a new number. */
  identity?: { number: string | null; externalId: string } | null
  /** When it's issued. */
  at: Date
}

export interface FiscalTaxProfile {
  taxId: string
  registration: string | null
  legalName: string
  tradeName: string | null
  activityCode: string | null
  activity: string | null
  address: Record<string, unknown>
  email: string | null
  phone: string | null
}

export interface FiscalSale {
  orderId: string
  /** The store's display number. */
  orderNumber: string
  currency: string
  pricesIncludeTax: boolean
  completedAt: Date
  totalMinor: number
  taxMinor: number
  store: { id: string; name: string; fiscal: Record<string, unknown> }
  terminal: { id: string; code: string; fiscal: Record<string, unknown> } | null
  lines: {
    description: string
    quantity: number
    /** What the customer pays for the line, tax included, after its discount. */
    grossMinor: number
    /**
     * The line's discount (promotions), tax included like `grossMinor`: the line's price before
     * the discount is `grossMinor + discountMinor`. 0 without one.
     */
    discountMinor: number
    /** The line's share of the order's tax. */
    taxMinor: number
    taxRateBps: number
    sku: string | null
  }[]
  /** Successful payments towards the total (tips excluded), net of refunds. */
  payments: {
    method: string
    amountMinor: number
    reference: string | null
    /** The payment type's fiscal settings, when one was used. */
    fiscal: Record<string, unknown> | null
  }[]
  /** Set for a business invoice. */
  taxProfile: FiscalTaxProfile | null
  /** Details a consumer chose to give (never asked for). */
  customer: { name: string | null; email: string | null; phone: string | null } | null
}

export interface IssuedDocument {
  kind: string
  number: string | null
  externalId: string
  document: unknown
  qrUrl: string | null
  /** The adapter's own notes, kept with the document and never sent. */
  meta?: Record<string, unknown>
}

/** A document as Tala stores it, for the adapter. */
export interface StoredDocument {
  id: string
  kind: string
  number: string | null
  externalId: string
  status: string
  stamp: string | null
  document: unknown
  signed: string | null
  meta: Record<string, unknown>
  issuedAt: Date
  acceptedAt: Date | null
}

export type Transmission =
  | { status: 'ACCEPTED'; stamp: string; signed: string; response: unknown }
  | { status: 'REJECTED'; message: string; signed: string | null; response: unknown }
  /** The authority didn't answer (after its own retry policy). */
  | { status: 'UNREACHABLE'; message: string; signed: string | null }
  /** Built and signed, not sent (manual transmission). */
  | { status: 'NOT_SENT'; signed: string }

export interface FiscalAttachment {
  filename: string
  contentType: string
  content: string | Uint8Array
}

export interface FiscalFile {
  filename: string
  contentType: string
  body: string
}

export interface AdjustmentRequest {
  direction: 'credit' | 'debit'
  /** The amount, tax included. */
  amountMinor: number
  /** What the line says, e.g. "Partial refund". */
  description: string
}

export interface InvalidationRequest {
  /** `rescinded`: the sale was undone (full refund). `error`: replaced by `replacement`. */
  reason: 'rescinded' | 'error' | 'other'
  replacement: StoredDocument | null
  note: string | null
  at: Date
}

/** Thrown by an adapter for settings or sales it can't handle, with a message for people. */
export class FiscalError extends Error {
  override name = 'FiscalError'
}
