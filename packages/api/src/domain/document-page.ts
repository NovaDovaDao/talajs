import type { TalaDb } from '@talajs/db'
import { HttpError } from '../errors.js'
import type { FiscalAdapter, FiscalAttachment } from '../fiscal.js'
import { newDocumentToken } from '../lib/secrets.js'
import type { TenantContext } from '../types.js'
import { audit } from './audit.js'
import { DOCUMENT_SELECT, type DocumentRow, view } from './fiscal.js'
import { customerCopy } from './fiscal-environment.js'
import { loadOrder, lockOrder } from './orders.js'

/**
 * The page where a customer downloads the tax document of a sale, by the private link on the
 * receipt (docs/design/dte.md, "The customer's page"). Whoever has the link has the document, so
 * nothing here logs the token or puts it in an error.
 */

const invoicesOf = (adapter: FiscalAdapter) => ({ kind: { in: Object.keys(adapter.kinds) } })

/**
 * A new link for the sale, over the old one: the old value is then nowhere, so the old link is an
 * unknown one. Also the first link of a sale from before the page.
 */
export async function replaceDocumentLink(ctx: TenantContext, id: string) {
  return ctx.db.$transaction(async (tx) => {
    await lockOrder(ctx, tx, id, undefined, { requireOpen: false })
    const invoices = ctx.fiscal
      ? await tx.fiscalDocument.count({ where: { orderId: id, ...invoicesOf(ctx.fiscal) } })
      : 0
    if (invoices === 0) {
      throw new HttpError(409, 'invalid_state', 'This sale has no tax document.')
    }
    const { number } = await tx.order.update({
      where: { id },
      data: { documentToken: newDocumentToken() },
      select: { number: true },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'order.document_link_replaced',
      subjectType: 'order',
      subjectId: id,
      details: { number },
    })
    return loadOrder(ctx, tx, id)
  })
}

// ── which document ──────────────────────────────────────────────────────────

/**
 * The invoice to show, from the sale's invoices (newest first): the newest accepted one, so a
 * reissue in progress still shows the valid document; else the newest that isn't voided; else the
 * newest. `correcting`: a newer one is on its way to replace it.
 */
export function chooseInvoice<Row extends { status: string }>(newestFirst: readonly Row[]) {
  const accepted = newestFirst.findIndex((r) => r.status === 'ACCEPTED')
  const row =
    newestFirst[accepted] ?? newestFirst.find((r) => r.status !== 'VOIDED') ?? newestFirst[0]
  if (!row) return null
  return {
    row,
    correcting: newestFirst.slice(0, Math.max(accepted, 0)).some((r) => r.status !== 'VOIDED'),
  }
}

export type DocumentState = 'ready' | 'waiting' | 'contingency' | 'rejected' | 'voided' | 'closed'

const STATE: Record<DocumentRow['status'], DocumentState> = {
  ACCEPTED: 'ready',
  PENDING: 'waiting',
  MANUAL: 'waiting',
  CONTINGENCY: 'contingency',
  REJECTED: 'rejected',
  VOIDED: 'voided',
  CLOSED: 'closed',
}

/** Only a document that the authority accepted, with its signature and its stamp. */
const hasFiles = (adapter: FiscalAdapter, row: DocumentRow) =>
  !!adapter.attachments &&
  (row.status === 'ACCEPTED' || row.status === 'VOIDED') &&
  !!row.signed &&
  !!row.stamp

/** The sale behind a link, and its invoice. From here on, only that business's database. */
async function findInvoice(db: TalaDb, adapter: FiscalAdapter, token: string) {
  const order = await db.client.order.findUnique({
    where: { documentToken: token },
    select: { id: true, tenantId: true, tenant: { select: { name: true } } },
  })
  if (!order) return null
  const tenant = db.forTenant(order.tenantId)
  const rows = await tenant.fiscalDocument.findMany({
    where: { orderId: order.id, ...invoicesOf(adapter) },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    select: DOCUMENT_SELECT,
  })
  const chosen = chooseInvoice(rows)
  return chosen && { ...chosen, db: tenant, businessName: order.tenant.name }
}

// ── the page and its files ──────────────────────────────────────────────────

/** What the page shows. Nothing about the customer, the items or the amounts. */
export interface DocumentPageView {
  businessName: string
  /** The document's type and lines, in the authority's language (`language`). */
  label: string
  lines: { label: string; value: string }[]
  language: string | null
  state: DocumentState
  /** From the authority's test environment: no legal value. */
  test: boolean
  /** It replaces an earlier document. */
  replaces: boolean
  /** A newer document is on its way to replace it. */
  correcting: boolean
  /** The PDF and the JSON can be downloaded. */
  files: boolean
  /** The authority's public lookup, once it has the document. */
  lookupUrl: string | null
}

export async function documentPageView(
  db: TalaDb,
  adapter: FiscalAdapter,
  token: string,
): Promise<DocumentPageView | null> {
  const found = await findInvoice(db, adapter, token)
  if (!found) return null
  const { row, correcting, businessName } = found
  const { label, receipt, qrUrl } = view(adapter, row)
  return {
    businessName,
    label,
    lines: receipt,
    language: adapter.language ?? null,
    state: STATE[row.status],
    test: !row.production,
    replaces: row.relatedId !== null,
    correcting,
    files: hasFiles(adapter, row),
    lookupUrl: row.stamp && qrUrl && /^https?:\/\//i.test(qrUrl) ? qrUrl : null,
  }
}

/** A file of the document that the page shows, or null when there's none to give. */
export async function documentFile(
  db: TalaDb,
  adapter: FiscalAdapter,
  token: string,
  contentType: string,
): Promise<FiscalAttachment | null> {
  const found = await findInvoice(db, adapter, token)
  if (!found || !hasFiles(adapter, found.row)) return null
  const { row } = found
  // Whatever its status or environment: a closed business still owes its customers their documents.
  const account = await found.db.fiscalAccount.findFirst({
    where: { adapter: adapter.id },
    select: { config: true },
  })
  const copy = await customerCopy(
    adapter,
    { tenantId: row.tenantId, config: (account?.config ?? {}) as Record<string, unknown> },
    row,
  )
  return copy.find((file) => file.contentType.startsWith(contentType)) ?? null
}
