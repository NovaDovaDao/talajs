import { divRoundHalfUp, priceOrder, safeMul, uuidv7 } from '@talajs/contracts'
import type { Prisma, TalaDb, TenantDb } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import type {
  AdjustmentRequest,
  FiscalAccountContext,
  FiscalAdapter,
  FiscalFile,
  FiscalSale,
  FiscalTaxProfile,
  InvalidationRequest,
  IssuedDocument,
  StoredDocument,
  Transmission,
} from '../fiscal.js'
import { FiscalError } from '../fiscal.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import { zip } from '../lib/zip.js'
import type { TenantContext, TenantTx } from '../types.js'
import { audit } from './audit.js'

/** What the fiscal flow needs outside a request (the queue consumer, the sweep). */
export interface FiscalServices {
  fiscal: FiscalAdapter | null
  encryptionKey: string | null
}

type Db = TenantDb | TenantTx

const ACCOUNT_SELECT = {
  id: true,
  tenantId: true,
  adapter: true,
  status: true,
  production: true,
  config: true,
  credentials: true,
  session: true,
  sessionExpiresAt: true,
  transmission: true,
  outageUntil: true,
} as const

type AccountRow = Prisma.FiscalAccountGetPayload<{ select: typeof ACCOUNT_SELECT }>

const DOCUMENT_SELECT = {
  id: true,
  tenantId: true,
  storeId: true,
  orderId: true,
  kind: true,
  number: true,
  externalId: true,
  status: true,
  stamp: true,
  document: true,
  signed: true,
  response: true,
  qrUrl: true,
  meta: true,
  relatedId: true,
  contingencyId: true,
  batch: true,
  taxProfileId: true,
  production: true,
  issuedAt: true,
  acceptedAt: true,
  attempts: true,
  nextAttemptAt: true,
  lastError: true,
} as const

type DocumentRow = Prisma.FiscalDocumentGetPayload<{ select: typeof DOCUMENT_SELECT }>

const stored = (row: DocumentRow): StoredDocument => ({
  id: row.id,
  kind: row.kind,
  number: row.number,
  externalId: row.externalId,
  status: row.status,
  stamp: row.stamp,
  document: row.document,
  signed: row.signed,
  meta: (row.meta ?? {}) as Record<string, unknown>,
  issuedAt: row.issuedAt,
  acceptedAt: row.acceptedAt,
})

/** Is this a document kind the adapter issues for sales (not an event)? */
/** Documents (invoices and notes, not events): sent, retried, deferred in contingency. */
const isSaleKind = (adapter: FiscalAdapter, kind: string) =>
  kind in adapter.kinds || kind in (adapter.adjustmentKinds ?? {})
/** Invoices: what stands for an order on its receipt. */
const isInvoiceKind = (adapter: FiscalAdapter, kind: string) => kind in adapter.kinds
export const kindLabel = (adapter: FiscalAdapter | null, kind: string) =>
  adapter?.kinds[kind] ?? adapter?.adjustmentKinds?.[kind] ?? kind

function accountContext(
  db: Db,
  row: AccountRow,
  encryptionKey: string | null,
): FiscalAccountContext {
  let secrets: Promise<Record<string, string>> | undefined
  return {
    tenantId: row.tenantId,
    production: row.production,
    config: (row.config ?? {}) as Record<string, unknown>,
    secrets: () => {
      secrets ??= row.credentials
        ? decryptSecret(row.credentials, encryptionKey).then((s) => JSON.parse(s))
        : Promise.resolve({})
      return secrets
    },
    session: {
      async get() {
        if (!row.session || !row.sessionExpiresAt) return null
        if (row.sessionExpiresAt.getTime() <= Date.now()) return null
        return {
          value: await decryptSecret(row.session, encryptionKey),
          expiresAt: row.sessionExpiresAt.getTime(),
        }
      },
      async set(value) {
        const session = await encryptSecret(value.value, encryptionKey)
        row.session = session
        row.sessionExpiresAt = new Date(value.expiresAt)
        await db.fiscalAccount.update({
          where: { id: row.id },
          data: { session, sessionExpiresAt: row.sessionExpiresAt },
        })
      },
    },
  }
}

async function accountRow(db: Db) {
  return db.fiscalAccount.findFirst({ select: ACCOUNT_SELECT })
}

/** The business's active account for the deployment's adapter, or null. */
async function activeAccount(db: Db, services: FiscalServices) {
  if (!services.fiscal) return null
  const row = await accountRow(db)
  if (!row || row.status !== 'ACTIVE' || row.adapter !== services.fiscal.id) return null
  return { row, account: accountContext(db, row, services.encryptionKey) }
}

/** Test environment only: the authority is treated as unreachable until then. */
const inOutage = (row: Pick<AccountRow, 'production' | 'outageUntil'>) =>
  !row.production && !!row.outageUntil && row.outageUntil.getTime() > Date.now()

function requireAdapter(ctx: TenantContext) {
  if (!ctx.fiscal) throw notFound('Tax documents')
  return ctx.fiscal
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// ── the account ─────────────────────────────────────────────────────────────

export async function getFiscalAccount(ctx: TenantContext) {
  const adapter = requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  const connected = !!row && row.adapter === adapter.id
  return {
    adapter: adapter.id,
    label: adapter.label,
    kinds: Object.entries({ ...adapter.kinds, ...adapter.adjustmentKinds }).map(([kind, name]) => ({
      kind,
      name,
    })),
    forms: {
      account: adapter.forms.account,
      store: adapter.forms.store ?? [],
      terminal: adapter.forms.terminal ?? [],
      paymentType: adapter.forms.paymentType ?? [],
      taxProfile: adapter.forms.taxProfile ?? [],
    },
    exports: Object.entries(adapter.exports ?? {}).map(([id, e]) => ({ id, label: e.label })),
    status: !connected ? 'NOT_SET_UP' : row.status === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
    production: connected ? row.production : false,
    config: connected ? ((row.config ?? {}) as Record<string, unknown>) : {},
    hasSecrets: connected && !!row.credentials,
    transmission: (connected && row.transmission === 'manual' ? 'manual' : 'automatic') as
      | 'automatic'
      | 'manual',
    outageUntil:
      connected && row.outageUntil && inOutage(row) ? row.outageUntil.toISOString() : null,
    testProgress: connected && !row.production ? await testProgress(ctx, adapter) : [],
    manualCount: connected ? await ctx.db.fiscalDocument.count({ where: { status: 'MANUAL' } }) : 0,
  }
}

/** Accepted test documents per kind, against what the adapter says the authority requires. */
async function testProgress(ctx: TenantContext, adapter: FiscalAdapter) {
  const required = adapter.testRequirements ?? []
  if (required.length === 0) return []
  const counts = await ctx.db.fiscalDocument.groupBy({
    by: ['kind'],
    where: {
      production: false,
      kind: { in: required.map((r) => r.kind) },
      // Invalidated documents were accepted first; they count.
      OR: [{ status: 'ACCEPTED' }, { status: 'VOIDED', stamp: { not: null } }],
    },
    _count: { _all: true },
  })
  return required.map((r) => ({
    kind: r.kind,
    label: r.label,
    required: r.count,
    accepted: counts.find((c) => c.kind === r.kind)?._count._all ?? 0,
  }))
}

export async function setupFiscalAccount(ctx: TenantContext, settings: Record<string, unknown>) {
  const adapter = requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  const current = row && row.adapter === adapter.id ? row : null
  const { transmission: wanted, ...rest } = settings
  if (wanted !== undefined && wanted !== 'automatic' && wanted !== 'manual') {
    throw new HttpError(400, 'validation_error', 'Transmission is automatic or manual')
  }
  const transmission = (wanted ?? current?.transmission ?? 'automatic') as 'automatic' | 'manual'
  settings = rest
  let result: Awaited<ReturnType<FiscalAdapter['setup']>>
  try {
    result = await adapter.setup(
      settings,
      current ? accountContext(ctx.db, current, ctx.encryptionKey) : null,
    )
  } catch (error) {
    throw new HttpError(400, 'validation_error', message(error))
  }
  let credentials = current?.credentials ?? null
  if (result.secrets) {
    const merged = {
      ...(current
        ? await accountContext(ctx.db, current, ctx.encryptionKey)
            .secrets()
            .catch(() => ({}))
        : {}),
      ...result.secrets,
    }
    credentials = await encryptSecret(JSON.stringify(merged), ctx.encryptionKey)
  }
  await ctx.db.$transaction(async (tx) => {
    const data = {
      adapter: adapter.id,
      config: result.config as Prisma.InputJsonValue,
      credentials,
      production: result.production,
      transmission,
      ...(result.production ? { outageUntil: null } : {}),
      status: 'ACTIVE' as const,
      // A new password or environment needs a new sign-in.
      session: null,
      sessionExpiresAt: null,
    }
    if (row) await tx.fiscalAccount.update({ where: { id: row.id }, data })
    else await tx.fiscalAccount.create({ data: { id: uuidv7(), tenantId: ctx.tenantId, ...data } })
    // Back to automatic: documents waiting to be sent by hand go out with the next sweep.
    if (transmission === 'automatic' && current?.transmission === 'manual') {
      await tx.fiscalDocument.updateMany({
        where: {
          status: 'MANUAL',
          kind: {
            in: [...Object.keys(adapter.kinds), ...Object.keys(adapter.adjustmentKinds ?? {})],
          },
        },
        data: { status: 'PENDING', nextAttemptAt: null },
      })
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_account.updated',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: {
        adapter: adapter.id,
        production: result.production,
        transmission,
        newSecrets: Object.keys(result.secrets ?? {}),
      },
    })
  })
  return getFiscalAccount(ctx)
}

/** Stop issuing documents for new sales. Documents already issued are still sent. */
export async function disableFiscalAccount(ctx: TenantContext) {
  requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  if (!row) throw notFound('Tax documents')
  await ctx.db.$transaction(async (tx) => {
    await tx.fiscalAccount.update({ where: { id: row.id }, data: { status: 'DISCONNECTED' } })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_account.disabled',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: {},
    })
  })
  return getFiscalAccount(ctx)
}

/** Check the account against the authority now. */
export async function checkFiscalAccount(ctx: TenantContext) {
  const adapter = requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  if (!row || row.adapter !== adapter.id) throw notFound('Tax documents')
  try {
    await adapter.check?.(accountContext(ctx.db, row, ctx.encryptionKey))
    return { ok: true, message: null }
  } catch (error) {
    return { ok: false, message: message(error) }
  }
}

// ── settings on stores, registers, payment types; tax profiles ──────────────

/** Validate a store's, register's or payment type's fiscal settings through the adapter. */
export function fiscalSettings(
  ctx: TenantContext,
  on: 'store' | 'terminal' | 'paymentType',
  input: Record<string, unknown>,
): Record<string, unknown> {
  const adapter = ctx.fiscal
  // Empty settings clear them; the adapter only checks settings that are given.
  if (!adapter || Object.keys(input).length === 0) return {}
  const check =
    on === 'store'
      ? adapter.storeSettings
      : on === 'terminal'
        ? adapter.terminalSettings
        : adapter.paymentTypeSettings
  try {
    return check ? check.call(adapter, input) : input
  } catch (error) {
    throw new HttpError(400, 'validation_error', message(error))
  }
}

export function validateTaxProfile(ctx: TenantContext, profile: FiscalTaxProfile) {
  try {
    ctx.fiscal?.validateTaxProfile?.(profile)
  } catch (error) {
    throw new HttpError(400, 'validation_error', message(error))
  }
}

// ── issuing ─────────────────────────────────────────────────────────────────

/** Take the next number of a sequence, under the row's lock. */
async function nextInSequence(tx: TenantTx, tenantId: string, key: string) {
  const row = await tx.fiscalSequence.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, last: 1n },
    update: { last: { increment: 1n } },
    select: { last: true },
  })
  return Number(row.last)
}

const TAX_PROFILE_SELECT = {
  taxId: true,
  registration: true,
  legalName: true,
  tradeName: true,
  activityCode: true,
  activity: true,
  address: true,
  email: true,
  phone: true,
} as const

function taxProfileOf(
  row: Prisma.CustomerTaxProfileGetPayload<{ select: typeof TAX_PROFILE_SELECT }>,
) {
  return { ...row, address: (row.address ?? {}) as Record<string, unknown> }
}

/** A completed order as the adapter sees it. */
async function saleOf(tx: Db, orderId: string, taxProfileId: string | null): Promise<FiscalSale> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      id: true,
      number: true,
      currency: true,
      pricesIncludeTax: true,
      completedAt: true,
      totalMinor: true,
      taxMinor: true,
      taxProfileId: true,
      store: { select: { id: true, name: true, fiscal: true } },
      terminal: { select: { id: true, code: true, fiscal: true } },
      customer: { select: { name: true, email: true, phone: true } },
      discounts: { where: { removedAt: null }, select: { lineId: true, amountMinor: true } },
      lines: {
        orderBy: [{ addedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          itemName: true,
          variantName: true,
          quantity: true,
          unitPriceMinor: true,
          modifiersTotalMinor: true,
          taxRateBps: true,
          voidedAt: true,
          modifiers: { select: { name: true } },
          variant: { select: { sku: true } },
        },
      },
      payments: {
        where: { status: 'SUCCESS' },
        select: {
          method: true,
          amountMinor: true,
          reference: true,
          paymentType: { select: { fiscal: true } },
          refunds: { where: { status: 'SUCCESS' }, select: { amountMinor: true } },
        },
      },
    },
  })
  const discounted = new Map<string, number>()
  for (const d of order.discounts) {
    discounted.set(d.lineId, (discounted.get(d.lineId) ?? 0) + d.amountMinor)
  }
  const priced = priceOrder({
    currency: order.currency,
    pricesIncludeTax: order.pricesIncludeTax,
    lines: order.lines.map((l) => ({
      unitPriceMinor: l.unitPriceMinor,
      modifierDeltasMinor: l.modifiersTotalMinor === 0 ? [] : [l.modifiersTotalMinor],
      quantity: l.quantity,
      taxRateBps: l.taxRateBps,
      voided: l.voidedAt !== null,
      discountMinor: discounted.get(l.id) ?? 0,
    })),
  })
  const profileId = taxProfileId ?? order.taxProfileId
  const profile = profileId
    ? await tx.customerTaxProfile.findUnique({
        where: { id: profileId },
        select: TAX_PROFILE_SELECT,
      })
    : null
  return {
    orderId: order.id,
    orderNumber: order.number,
    currency: order.currency,
    pricesIncludeTax: order.pricesIncludeTax,
    completedAt: order.completedAt ?? new Date(),
    totalMinor: order.totalMinor,
    taxMinor: order.taxMinor,
    store: {
      id: order.store.id,
      name: order.store.name,
      fiscal: (order.store.fiscal ?? {}) as Record<string, unknown>,
    },
    terminal: order.terminal
      ? {
          id: order.terminal.id,
          code: order.terminal.code,
          fiscal: (order.terminal.fiscal ?? {}) as Record<string, unknown>,
        }
      : null,
    lines: order.lines.flatMap((l, i) => {
      const p = priced.lines[i]
      if (l.voidedAt || !p || p.lineTotalMinor === 0) return []
      const name = [l.itemName, l.variantName].filter(Boolean).join(' ')
      const mods = l.modifiers.map((m) => m.name).join(', ')
      return [
        {
          description: mods ? `${name} (${mods})` : name,
          quantity: l.quantity,
          grossMinor: order.pricesIncludeTax ? p.amountMinor : p.amountMinor + p.taxMinor,
          // Tax included, like `grossMinor`: with net prices, the tax the discount saved is added.
          discountMinor: order.pricesIncludeTax
            ? p.discountMinor
            : p.discountMinor + divRoundHalfUp(safeMul(p.discountMinor, l.taxRateBps), 10_000),
          taxMinor: p.taxMinor,
          taxRateBps: l.taxRateBps,
          sku: l.variant?.sku ?? null,
        },
      ]
    }),
    payments: order.payments
      .map((p) => ({
        method: p.method,
        amountMinor: p.amountMinor - p.refunds.reduce((s, r) => s + r.amountMinor, 0),
        reference: p.reference,
        fiscal: p.paymentType ? ((p.paymentType.fiscal ?? {}) as Record<string, unknown>) : null,
      }))
      .filter((p) => p.amountMinor > 0),
    taxProfile: profile ? taxProfileOf(profile) : null,
    customer: order.customer,
  }
}

/**
 * Issue a completed order's document, inside the transaction that completes it. Does nothing
 * without an active account. Throws (rolling the sale back) when the adapter can't build one,
 * e.g. a business invoice with incomplete tax details: better to fix it at the counter.
 */
export async function issueForOrder(
  ctx: Pick<TenantContext, 'tenantId' | 'fiscal' | 'encryptionKey'>,
  tx: TenantTx,
  orderId: string,
) {
  const active = await activeAccount(tx, { fiscal: ctx.fiscal, encryptionKey: ctx.encryptionKey })
  if (!active || !ctx.fiscal) return null
  const at = new Date()
  const sale = await saleOf(tx, orderId, null)
  let issued: IssuedDocument
  try {
    issued = await ctx.fiscal.issue(sale, active.account, {
      sequence: (key) => nextInSequence(tx, ctx.tenantId, key),
      at,
    })
  } catch (error) {
    if (error instanceof FiscalError) throw new HttpError(422, 'fiscal_error', error.message)
    throw error
  }
  const id = uuidv7()
  await tx.fiscalDocument.create({
    data: {
      id,
      tenantId: ctx.tenantId,
      storeId: sale.store.id,
      orderId,
      kind: issued.kind,
      number: issued.number,
      externalId: issued.externalId,
      document: issued.document as Prisma.InputJsonValue,
      qrUrl: issued.qrUrl,
      meta: (issued.meta ?? {}) as Prisma.InputJsonValue,
      taxProfileId: (
        await tx.order.findUnique({ where: { id: orderId }, select: { taxProfileId: true } })
      )?.taxProfileId,
      production: active.row.production,
      issuedAt: at,
    },
  })
  return id
}

// ── sending ─────────────────────────────────────────────────────────────────

/** Minutes until a failed send is tried again: 1, 2, 4, … capped at an hour. */
const retryIn = (attempts: number) => Math.min(2 ** attempts, 60) * 60_000
/** How long a sender holds a document before another may try. */
const LEASE_MS = 2 * 60_000

/** Claim a pending document for sending, so two workers never send it at once. */
async function claim(db: Db, id: string) {
  const now = new Date()
  const { count } = await db.fiscalDocument.updateMany({
    where: {
      id,
      status: 'PENDING',
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
    data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
  })
  return count === 1
}

async function reviewOnce(
  db: Db,
  tenantId: string,
  subjectId: string,
  details: Record<string, unknown>,
) {
  const open = await db.reviewItem.count({
    where: { kind: 'FISCAL', subjectType: 'fiscal_document', subjectId, status: 'OPEN' },
  })
  if (open > 0) return
  await db.reviewItem.create({
    data: {
      id: uuidv7(),
      tenantId,
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId,
      details: details as Prisma.InputJsonValue,
    },
  })
}

async function record(db: Db, tenantId: string, row: DocumentRow, t: Transmission) {
  const attempts = row.attempts + 1
  if (t.status === 'ACCEPTED') {
    await db.fiscalDocument.update({
      where: { id: row.id },
      data: {
        status: 'ACCEPTED',
        stamp: t.stamp,
        signed: t.signed,
        response: t.response as Prisma.InputJsonValue,
        acceptedAt: new Date(),
        attempts,
        nextAttemptAt: null,
        lastError: null,
      },
    })
    return 'ACCEPTED' as const
  }
  if (t.status === 'REJECTED') {
    await db.fiscalDocument.update({
      where: { id: row.id },
      data: {
        status: 'REJECTED',
        signed: t.signed,
        response: t.response as Prisma.InputJsonValue,
        attempts,
        nextAttemptAt: null,
        lastError: t.message.slice(0, 1000),
      },
    })
    await reviewOnce(db, tenantId, row.id, {
      message: `Tax document ${row.number ?? row.externalId} was rejected: ${t.message}`,
      reason: 'rejected',
      orderId: row.orderId,
      documentId: row.id,
      response: t.response as Prisma.InputJsonValue,
    })
    return 'REJECTED' as const
  }
  return null
}

/**
 * Send one document. Accepted and rejected documents are recorded; when the authority can't be
 * reached, documents go into contingency (or are retried later, for adapters without one).
 */
export async function transmitDocument(db: TenantDb, services: FiscalServices, id: string) {
  const adapter = services.fiscal
  if (!adapter) return null
  const row = await db.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT })
  if (!row || row.status !== 'PENDING') return row?.status ?? null
  const sending = await sendingAccount(db, services)
  if (!sending) return 'PENDING'
  const { account } = sending
  if (!(await claim(db, id))) return 'PENDING'

  // Manual transmission: sign it and leave it for someone to send by hand.
  if (sending.row.transmission === 'manual') {
    const signed = await adapter.sign(stored(row), account)
    await db.fiscalDocument.update({
      where: { id },
      data: { status: 'MANUAL', signed, nextAttemptAt: null, lastError: null },
    })
    return 'MANUAL'
  }

  let t: Transmission
  try {
    t = inOutage(sending.row)
      ? { status: 'UNREACHABLE', message: 'Simulated outage (test environment)', signed: null }
      : await adapter.transmit(stored(row), account)
  } catch (error) {
    // Not an outage (e.g. refused credentials): keep it pending and try again later.
    await db.fiscalDocument.update({
      where: { id },
      data: {
        attempts: row.attempts + 1,
        nextAttemptAt: new Date(Date.now() + retryIn(row.attempts)),
        lastError: message(error).slice(0, 1000),
      },
    })
    if (row.attempts + 1 >= 3) {
      await reviewOnce(db, row.tenantId, row.id, {
        message: `Tax document ${row.number ?? row.externalId} couldn't be sent: ${message(error)}`,
        reason: 'send_failed',
        orderId: row.orderId,
        documentId: row.id,
      })
    }
    return 'PENDING'
  }
  const done = await record(db, row.tenantId, row, t)
  if (done) return done

  if (t.status === 'UNREACHABLE' && adapter.contingency && isSaleKind(adapter, row.kind)) {
    const deferred = await adapter.contingency.defer(stored(row), account)
    await db.fiscalDocument.update({
      where: { id },
      data: {
        status: 'CONTINGENCY',
        document: deferred.document as Prisma.InputJsonValue,
        signed: null,
        attempts: row.attempts + 1,
        nextAttemptAt: null,
        lastError: t.message.slice(0, 1000),
      },
    })
    return 'CONTINGENCY'
  }
  await db.fiscalDocument.update({
    where: { id },
    data: {
      attempts: row.attempts + 1,
      nextAttemptAt: new Date(Date.now() + retryIn(row.attempts)),
      lastError: t.status === 'UNREACHABLE' ? t.message.slice(0, 1000) : null,
    },
  })
  return 'PENDING'
}

/** The account documents are sent with: active, or turned off (issued documents still go). */
async function sendingAccount(db: Db, services: FiscalServices) {
  if (!services.fiscal) return null
  const row = await accountRow(db)
  if (!row || row.adapter !== services.fiscal.id) return null
  return { row, account: accountContext(db, row, services.encryptionKey) }
}

async function accountForSending(db: Db, services: FiscalServices) {
  return (await sendingAccount(db, services))?.account ?? null
}

/** Send an order's pending documents (from the queue consumer, after the sale). */
export async function transmitOrder(db: TenantDb, services: FiscalServices, orderId: string) {
  if (!services.fiscal) return
  const pending = await db.fiscalDocument.findMany({
    where: { orderId, status: 'PENDING' },
    select: { id: true },
  })
  for (const { id } of pending) await transmitDocument(db, services, id)
}

// ── contingency ─────────────────────────────────────────────────────────────

/**
 * Work through a business's contingency: report the documents issued offline, send them in
 * batches once the report is accepted, then collect the results.
 */
async function resolveContingency(db: TenantDb, services: FiscalServices, tenantId: string) {
  const adapter = services.fiscal
  const contingency = adapter?.contingency
  if (!adapter || !contingency) return
  const sending = await sendingAccount(db, services)
  if (!sending || inOutage(sending.row) || sending.row.transmission === 'manual') return
  const { account } = sending

  // 1. Report documents not yet reported (by store: an event belongs to one establishment).
  const unreported = await db.fiscalDocument.findMany({
    where: { status: 'CONTINGENCY', contingencyId: null },
    orderBy: { issuedAt: 'asc' },
    take: 1000,
    select: DOCUMENT_SELECT,
  })
  const byStore = new Map<string, DocumentRow[]>()
  for (const d of unreported) byStore.set(d.storeId, [...(byStore.get(d.storeId) ?? []), d])
  for (const [storeId, docs] of byStore) {
    const first = docs[0]
    const last = docs[docs.length - 1]
    if (!first || !last) continue
    let result: Awaited<ReturnType<typeof contingency.report>>
    try {
      result = await contingency.report(
        docs.map(stored),
        { from: first.issuedAt, to: last.issuedAt },
        account,
      )
    } catch (error) {
      console.error('tala: contingency report failed', error)
      continue
    }
    if (result.transmission.status === 'UNREACHABLE') continue
    const eventId = uuidv7()
    const accepted = result.transmission.status === 'ACCEPTED'
    await db.$transaction(async (tx) => {
      await tx.fiscalDocument.create({
        data: {
          id: eventId,
          tenantId,
          storeId,
          kind: result.event.kind,
          number: result.event.number,
          externalId: result.event.externalId,
          document: result.event.document as Prisma.InputJsonValue,
          status: accepted ? 'ACCEPTED' : 'REJECTED',
          stamp: result.transmission.status === 'ACCEPTED' ? result.transmission.stamp : null,
          signed: result.transmission.signed,
          response: ('response' in result.transmission
            ? result.transmission.response
            : null) as Prisma.InputJsonValue,
          production: sending.row.production,
          issuedAt: new Date(),
          acceptedAt: accepted ? new Date() : null,
          lastError: result.transmission.status === 'REJECTED' ? result.transmission.message : null,
        },
      })
      if (accepted) {
        await tx.fiscalDocument.updateMany({
          where: { id: { in: docs.map((d) => d.id) } },
          data: { contingencyId: eventId },
        })
      } else if (result.transmission.status === 'REJECTED') {
        await reviewOnce(tx, tenantId, eventId, {
          message: `The contingency report was rejected: ${result.transmission.message}`,
          reason: 'contingency_rejected',
          documentId: eventId,
        })
      }
    })
  }

  // 2. Send reported documents, in batches.
  const toSend = await db.fiscalDocument.findMany({
    where: { status: 'CONTINGENCY', contingencyId: { not: null }, batch: null },
    orderBy: { issuedAt: 'asc' },
    take: 100,
    select: DOCUMENT_SELECT,
  })
  if (toSend.length > 0) {
    try {
      const sent = await contingency.send(toSend.map(stored), account)
      for (const d of toSend) {
        await db.fiscalDocument.update({
          where: { id: d.id },
          data: { batch: sent.batch, signed: sent.signed[d.id] ?? null },
        })
      }
    } catch (error) {
      console.error('tala: contingency batch failed', error)
    }
  }

  // 3. Collect batch results.
  const batches = await db.fiscalDocument.findMany({
    where: { status: 'CONTINGENCY', batch: { not: null } },
    select: { batch: true },
    distinct: ['batch'],
    take: 20,
  })
  for (const { batch } of batches) {
    if (!batch) continue
    const results = await contingency.results(batch, account).catch(() => null)
    if (!results) continue
    const docs = await db.fiscalDocument.findMany({
      where: { batch, status: 'CONTINGENCY' },
      select: DOCUMENT_SELECT,
    })
    for (const d of docs) {
      const t = results[d.externalId]
      if (t) await record(db, tenantId, d, { ...t, signed: t.signed || d.signed } as Transmission)
    }
  }
}

/**
 * Send what's due and work through contingencies, in every business (for a Cron Trigger, e.g.
 * every 10 minutes next to `sweepCheckouts`). Pass the app's fiscal adapter and encryption key.
 */
export async function sweepFiscal(db: TalaDb, services: FiscalServices) {
  if (!services.fiscal) return { sent: 0 }
  const now = new Date()
  const due = await db.client.fiscalDocument.findMany({
    where: {
      OR: [
        { status: 'PENDING', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: 'CONTINGENCY' },
      ],
    },
    select: { tenantId: true },
    distinct: ['tenantId'],
    take: 100,
  })
  let sent = 0
  for (const { tenantId } of due) {
    const tdb = db.forTenant(tenantId)
    const pending = await tdb.fiscalDocument.findMany({
      where: { status: 'PENDING', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      orderBy: { issuedAt: 'asc' },
      take: 50,
      select: { id: true },
    })
    for (const { id } of pending) {
      if ((await transmitDocument(tdb, services, id)) === 'ACCEPTED') sent++
    }
    await resolveContingency(tdb, services, tenantId)
  }
  return { sent }
}

// ── viewing ─────────────────────────────────────────────────────────────────

export interface FiscalDocumentView {
  id: string
  orderId: string | null
  storeId: string
  kind: string
  label: string
  number: string | null
  externalId: string
  status: string
  stamp: string | null
  qrUrl: string | null
  relatedId: string | null
  issuedAt: string
  acceptedAt: string | null
  lastError: string | null
  /** Takes credit and debit notes. */
  adjustable: boolean
  /** What a receipt shows. */
  receipt: { label: string; value: string }[]
}

function view(adapter: FiscalAdapter | null, row: DocumentRow): FiscalDocumentView {
  const receipt = adapter && isSaleKind(adapter, row.kind) ? adapter.receipt(stored(row)) : null
  return {
    id: row.id,
    orderId: row.orderId,
    storeId: row.storeId,
    kind: row.kind,
    label: kindLabel(adapter, row.kind),
    number: row.number,
    externalId: row.externalId,
    status: row.status,
    stamp: row.stamp,
    qrUrl: receipt?.qrUrl ?? row.qrUrl,
    relatedId: row.relatedId,
    issuedAt: row.issuedAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    lastError: row.lastError,
    adjustable:
      !!adapter?.adjust &&
      row.status === 'ACCEPTED' &&
      (adapter.adjustable ?? []).includes(row.kind),
    receipt: receipt?.lines ?? [],
  }
}

/** An order's current document (the latest that isn't voided), for receipts. */
export async function orderDocument(
  ctx: Pick<TenantContext, 'fiscal'>,
  db: Pick<TenantTx, 'fiscalDocument'>,
  orderId: string,
) {
  const rows = await db.fiscalDocument.findMany({
    where: { orderId, ...(ctx.fiscal ? { kind: { in: Object.keys(ctx.fiscal.kinds) } } : {}) },
    orderBy: { issuedAt: 'desc' },
    select: DOCUMENT_SELECT,
  })
  const current = rows.find((r) => r.status !== 'VOIDED') ?? null
  return current ? view(ctx.fiscal, current) : null
}

export async function listFiscalDocuments(
  ctx: TenantContext,
  query: {
    orderId?: string | undefined
    relatedId?: string[] | undefined
    status?: string | undefined
    kind?: string | undefined
    limit: number
    cursor?: string | undefined
  },
) {
  const rows = await ctx.db.fiscalDocument.findMany({
    where: {
      ...(query.orderId ? { orderId: query.orderId } : {}),
      ...(query.relatedId ? { relatedId: { in: query.relatedId } } : {}),
      ...(query.status ? { status: query.status as DocumentRow['status'] } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(ctx.storeIds.length ? { storeId: { in: ctx.storeIds } } : {}),
    },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: DOCUMENT_SELECT,
  })
  const page = rows.slice(0, query.limit)
  return {
    data: page.map((r) => view(ctx.fiscal, r)),
    nextCursor: rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
  }
}

export async function getFiscalDocument(ctx: TenantContext, id: string) {
  const row = await ctx.db.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT })
  if (!row || (ctx.storeIds.length && !ctx.storeIds.includes(row.storeId))) {
    throw notFound('Tax document')
  }
  return {
    ...view(ctx.fiscal, row),
    document: row.document,
    signed: row.signed,
    response: row.response,
  }
}

// ── fixing ──────────────────────────────────────────────────────────────────

async function loadDocument(ctx: TenantContext, id: string) {
  const row = await ctx.db.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT })
  if (!row || (ctx.storeIds.length && !ctx.storeIds.includes(row.storeId))) {
    throw notFound('Tax document')
  }
  return row
}

async function requireAccount(ctx: TenantContext) {
  const account = await accountForSending(ctx.db, ctx)
  if (!account) throw new HttpError(409, 'invalid_state', 'Set up tax documents first')
  return account
}

async function resolveReviews(db: Db, documentId: string, actor: string, note: string) {
  await db.reviewItem.updateMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId: documentId,
      status: 'OPEN',
    },
    data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: actor, resolution: { note } },
  })
}

/**
 * Send a rejected document again, rebuilt from the order as it is now (e.g. after fixing the
 * customer's tax details), keeping its number and identity.
 */
export async function resendDocument(
  ctx: TenantContext,
  id: string,
  input: { taxProfileId?: string | null } = {},
) {
  const adapter = requireAdapter(ctx)
  const row = await loadDocument(ctx, id)
  if (row.status !== 'REJECTED') {
    throw new HttpError(409, 'invalid_state', 'Only rejected documents can be sent again')
  }
  if (!row.orderId)
    throw new HttpError(409, 'invalid_state', 'Only sale documents can be sent again')
  const account = await requireAccount(ctx)
  const orderId = row.orderId
  await ctx.db.$transaction(async (tx) => {
    if (input.taxProfileId !== undefined) {
      await tx.order.update({ where: { id: orderId }, data: { taxProfileId: input.taxProfileId } })
    }
    const sale = await saleOf(tx, orderId, null)
    let issued: IssuedDocument
    try {
      issued = await adapter.issue(sale, account, {
        sequence: (key) => nextInSequence(tx, ctx.tenantId, key),
        identity: { number: row.number, externalId: row.externalId },
        at: row.issuedAt,
      })
    } catch (error) {
      throw new HttpError(422, 'fiscal_error', message(error))
    }
    if (issued.kind !== row.kind) {
      throw new HttpError(
        409,
        'invalid_state',
        'The document type changed; reissue it instead of sending it again',
      )
    }
    await tx.fiscalDocument.update({
      where: { id },
      data: {
        document: issued.document as Prisma.InputJsonValue,
        qrUrl: issued.qrUrl,
        meta: (issued.meta ?? {}) as Prisma.InputJsonValue,
        status: 'PENDING',
        signed: null,
        nextAttemptAt: null,
        lastError: null,
        taxProfileId: sale.taxProfile ? (input.taxProfileId ?? undefined) : null,
      },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_document.resent',
      subjectType: 'fiscal_document',
      subjectId: id,
      details: { number: row.number },
    })
  })
  const status = await transmitDocument(ctx.db, ctx, id)
  if (status === 'ACCEPTED') await resolveReviews(ctx.db, id, ctx.actor, 'Sent again and accepted')
  return getFiscalDocument(ctx, id)
}

async function invalidateRow(
  ctx: TenantContext,
  row: DocumentRow,
  request: Omit<InvalidationRequest, 'at'>,
) {
  const adapter = requireAdapter(ctx)
  const sending = await sendingAccount(ctx.db, ctx)
  if (!sending) throw new HttpError(409, 'invalid_state', 'Set up tax documents first')
  const manual = sending.row.transmission === 'manual'
  if (!manual && inOutage(sending.row)) {
    throw new HttpError(503, 'fiscal_unavailable', 'The tax authority is down (simulated outage)')
  }
  const at = new Date()
  let result: Awaited<ReturnType<FiscalAdapter['invalidate']>>
  try {
    result = await adapter.invalidate(
      stored(row),
      { ...request, at, send: !manual },
      sending.account,
    )
  } catch (error) {
    throw new HttpError(422, 'fiscal_error', message(error))
  }
  const t = result.transmission
  if (t.status === 'UNREACHABLE') {
    throw new HttpError(503, 'fiscal_unavailable', `The tax authority didn't answer: ${t.message}`)
  }
  const eventId = uuidv7()
  await ctx.db.$transaction(async (tx) => {
    await tx.fiscalDocument.create({
      data: {
        id: eventId,
        tenantId: ctx.tenantId,
        storeId: row.storeId,
        kind: result.event.kind,
        number: result.event.number,
        externalId: result.event.externalId,
        document: result.event.document as Prisma.InputJsonValue,
        meta: (result.event.meta ?? {}) as Prisma.InputJsonValue,
        // Manual transmission: signed, waiting to be sent by hand.
        status: t.status === 'NOT_SENT' ? 'MANUAL' : t.status,
        stamp: t.status === 'ACCEPTED' ? t.stamp : null,
        signed: t.signed,
        response: ('response' in t ? t.response : null) as Prisma.InputJsonValue,
        relatedId: row.id,
        production: row.production,
        issuedAt: at,
        acceptedAt: t.status === 'ACCEPTED' ? at : null,
        lastError: t.status === 'REJECTED' ? t.message : null,
      },
    })
    if (t.status === 'ACCEPTED') {
      await tx.fiscalDocument.update({ where: { id: row.id }, data: { status: 'VOIDED' } })
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_document.invalidated',
      subjectType: 'fiscal_document',
      subjectId: row.id,
      details: { reason: request.reason, status: t.status, event: eventId },
    })
  })
  if (t.status === 'REJECTED') {
    throw new HttpError(422, 'fiscal_error', `The invalidation was rejected: ${t.message}`)
  }
  return eventId
}

/** Invalidate an accepted document because the sale was undone (refunded in full). */
export async function invalidateDocument(
  ctx: TenantContext,
  id: string,
  input: { note?: string | null } = {},
) {
  const row = await loadDocument(ctx, id)
  if (row.status !== 'ACCEPTED' || !ctx.fiscal || !isSaleKind(ctx.fiscal, row.kind)) {
    throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be invalidated')
  }
  await invalidateRow(ctx, row, {
    reason: 'rescinded',
    replacement: null,
    note: input.note ?? null,
  })
  return getFiscalDocument(ctx, id)
}

/**
 * Replace an accepted document (e.g. the customer's details were wrong, or they wanted a
 * business invoice): issue a new one from the order as it is now, send it, then invalidate the
 * original naming the new one.
 */
export async function reissueDocument(
  ctx: TenantContext,
  id: string,
  input: { taxProfileId?: string | null; note?: string | null } = {},
) {
  const adapter = requireAdapter(ctx)
  const row = await loadDocument(ctx, id)
  if (row.status !== 'ACCEPTED' || !row.orderId || !isInvoiceKind(adapter, row.kind)) {
    throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be reissued')
  }
  const account = await requireAccount(ctx)
  const orderId = row.orderId
  const newId = uuidv7()
  await ctx.db.$transaction(async (tx) => {
    if (input.taxProfileId !== undefined) {
      await tx.order.update({ where: { id: orderId }, data: { taxProfileId: input.taxProfileId } })
    }
    const sale = await saleOf(tx, orderId, null)
    const at = new Date()
    let issued: IssuedDocument
    try {
      issued = await adapter.issue(sale, account, {
        sequence: (key) => nextInSequence(tx, ctx.tenantId, key),
        at,
      })
    } catch (error) {
      throw new HttpError(422, 'fiscal_error', message(error))
    }
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { taxProfileId: true },
    })
    await tx.fiscalDocument.create({
      data: {
        id: newId,
        tenantId: ctx.tenantId,
        storeId: row.storeId,
        orderId,
        kind: issued.kind,
        number: issued.number,
        externalId: issued.externalId,
        document: issued.document as Prisma.InputJsonValue,
        qrUrl: issued.qrUrl,
        meta: (issued.meta ?? {}) as Prisma.InputJsonValue,
        relatedId: row.id,
        taxProfileId: order.taxProfileId,
        production: account.production,
        issuedAt: at,
      },
    })
  })
  const status = await transmitDocument(ctx.db, ctx, newId)
  if (status !== 'ACCEPTED') {
    // The replacement stays (pending, in contingency or rejected); the original stays valid.
    return getFiscalDocument(ctx, newId)
  }
  const replacement = await ctx.db.fiscalDocument.findUniqueOrThrow({
    where: { id: newId },
    select: DOCUMENT_SELECT,
  })
  await invalidateRow(ctx, row, {
    reason: 'error',
    replacement: stored(replacement),
    note: input.note ?? null,
  })
  return getFiscalDocument(ctx, newId)
}

/** After a refund: invalidate the order's document if the sale is now fully refunded. */
export async function invalidateIfRefunded(
  ctx: TenantContext,
  orderId: string,
  refundId?: string | null,
): Promise<'invalidated' | 'adjusted' | 'partial' | null> {
  const adapter = ctx.fiscal
  if (!adapter) return null
  const doc = await ctx.db.fiscalDocument.findFirst({
    where: { orderId, status: 'ACCEPTED', kind: { in: Object.keys(adapter.kinds) } },
    orderBy: { issuedAt: 'desc' },
    select: DOCUMENT_SELECT,
  })
  if (!doc) return null
  const payments = await ctx.db.payment.findMany({
    where: { orderId, status: 'SUCCESS' },
    select: {
      amountMinor: true,
      refunds: { where: { status: 'SUCCESS' }, select: { id: true, amountMinor: true } },
    },
  })
  const left = payments.reduce(
    (s, p) => s + p.amountMinor - p.refunds.reduce((r, x) => r + x.amountMinor, 0),
    0,
  )
  if (left <= 0) {
    await invalidateRow(ctx, doc, { reason: 'rescinded', replacement: null, note: 'Refunded' })
    return 'invalidated'
  }
  // Partly refunded: a credit note for this refund, where the document's kind takes one.
  const refund = refundId
    ? payments.flatMap((p) => p.refunds).find((r) => r.id === refundId)
    : undefined
  if (refund && adapter.adjust) {
    const done = await ctx.db.fiscalDocument.count({
      where: { relatedId: doc.id, meta: { path: ['refundId'], equals: refund.id } },
    })
    if (done > 0) return 'adjusted'
    try {
      await adjustRow(
        ctx,
        doc,
        {
          direction: 'credit',
          amountMinor: refund.amountMinor,
          description: 'Devolución parcial',
        },
        { refundId: refund.id },
      )
      return 'adjusted'
    } catch (error) {
      if (!(error instanceof HttpError) || error.code !== 'fiscal_error') throw error
    }
  }
  await reviewOnce(ctx.db, ctx.tenantId, doc.id, {
    message: `Order refunded in part: its tax document ${doc.number ?? doc.externalId} still shows the full sale.`,
    reason: 'partial_refund',
    orderId,
    documentId: doc.id,
  })
  return 'partial'
}

/** Issue a note adjusting an accepted document, then send it (or leave it to send by hand). */
async function adjustRow(
  ctx: TenantContext,
  row: DocumentRow,
  request: AdjustmentRequest,
  meta: Record<string, unknown> = {},
) {
  const adapter = requireAdapter(ctx)
  if (!adapter.adjust) {
    throw new HttpError(
      422,
      'fiscal_error',
      "This authority's documents can't be adjusted with notes",
    )
  }
  if (row.status !== 'ACCEPTED' || !row.orderId || !isInvoiceKind(adapter, row.kind)) {
    throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be adjusted')
  }
  const account = await requireAccount(ctx)
  const orderId = row.orderId
  const id = uuidv7()
  await ctx.db.$transaction(async (tx) => {
    const sale = await saleOf(tx, orderId, row.taxProfileId)
    const at = new Date()
    let issued: IssuedDocument
    try {
      issued = await (adapter.adjust as NonNullable<FiscalAdapter['adjust']>)(
        stored(row),
        request,
        sale,
        account,
        { sequence: (key) => nextInSequence(tx, ctx.tenantId, key), at },
      )
    } catch (error) {
      throw new HttpError(422, 'fiscal_error', message(error))
    }
    await tx.fiscalDocument.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        storeId: row.storeId,
        orderId,
        kind: issued.kind,
        number: issued.number,
        externalId: issued.externalId,
        document: issued.document as Prisma.InputJsonValue,
        qrUrl: issued.qrUrl,
        meta: { ...(issued.meta ?? {}), ...meta } as Prisma.InputJsonValue,
        relatedId: row.id,
        taxProfileId: row.taxProfileId,
        production: account.production,
        issuedAt: at,
      },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_document.adjusted',
      subjectType: 'fiscal_document',
      subjectId: row.id,
      details: {
        kind: issued.kind,
        direction: request.direction,
        amountMinor: request.amountMinor,
      },
    })
  })
  await transmitDocument(ctx.db, ctx, id)
  return id
}

/** A credit or debit note on an accepted document (a partial refund, a price correction). */
export async function adjustDocument(ctx: TenantContext, id: string, request: AdjustmentRequest) {
  const row = await loadDocument(ctx, id)
  const noteId = await adjustRow(ctx, row, request)
  return getFiscalDocument(ctx, noteId)
}

/** Run one of the adapter's exports over a month of accepted documents. */
export async function runExport(
  ctx: TenantContext,
  exportId: string,
  query: { month: string; storeId?: string | undefined },
) {
  const adapter = requireAdapter(ctx)
  const exporter = adapter.exports?.[exportId]
  if (!exporter) throw notFound('Export')
  const [year, month] = query.month.split('-').map(Number) as [number, number]
  // A month in the documents' own terms: the adapter filters precisely by issue date.
  const from = new Date(Date.UTC(year, month - 1, 1) - 86_400_000)
  const to = new Date(Date.UTC(year, month, 1) + 86_400_000)
  const rows = await ctx.db.fiscalDocument.findMany({
    where: {
      issuedAt: { gte: from, lt: to },
      status: { in: ['ACCEPTED', 'VOIDED'] },
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(ctx.storeIds.length ? { storeId: { in: ctx.storeIds } } : {}),
    },
    orderBy: { issuedAt: 'asc' },
    select: DOCUMENT_SELECT,
  })
  const account = await requireAccount(ctx)
  return exporter.run(rows.map(stored), query.month, account)
}

// ── manual transmission and the test stage ──────────────────────────────────

/** The files to send by hand for a document. */
function filesOf(adapter: FiscalAdapter, row: DocumentRow): FiscalFile[] {
  const doc = stored(row)
  if (adapter.downloads) return adapter.downloads(doc)
  const base = (row.number ?? row.externalId).replace(/[^\w.-]+/g, '_')
  return [
    {
      filename: `${base}.json`,
      contentType: 'application/json',
      body: `${JSON.stringify(row.document, null, 2)}\n`,
    },
  ]
}

/** A document's files: one by name, or all of them as a zip. */
export async function downloadDocument(ctx: TenantContext, id: string, file?: string) {
  const adapter = requireAdapter(ctx)
  const row = await loadDocument(ctx, id)
  if (!row.signed && row.status === 'MANUAL') {
    throw new HttpError(409, 'invalid_state', 'The document is not signed yet')
  }
  const files = filesOf(adapter, row)
  if (file) {
    const found = files.find((f) => f.filename === file)
    if (!found) throw notFound('File')
    return found
  }
  const base = (row.number ?? row.externalId).replace(/[^\w.-]+/g, '_')
  return {
    filename: `${base}.zip`,
    contentType: 'application/zip',
    body: zip(files.map((f) => ({ name: f.filename, body: f.body }))),
  }
}

/** Several documents' files in one zip, a folder each: e.g. everything waiting to be sent. */
export async function downloadDocuments(
  ctx: TenantContext,
  query: {
    status: string
    from?: string | undefined
    to?: string | undefined
    kind?: string | undefined
  },
) {
  const adapter = requireAdapter(ctx)
  const rows = await ctx.db.fiscalDocument.findMany({
    where: {
      status: query.status as DocumentRow['status'],
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.from || query.to
        ? {
            issuedAt: {
              ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}),
              ...(query.to
                ? { lt: new Date(Date.parse(`${query.to}T00:00:00Z`) + 86_400_000) }
                : {}),
            },
          }
        : {}),
      ...(ctx.storeIds.length ? { storeId: { in: ctx.storeIds } } : {}),
    },
    orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
    take: 1000,
    select: DOCUMENT_SELECT,
  })
  if (rows.length === 0) throw notFound('Documents')
  const entries = rows.flatMap((row) => {
    const folder = (row.number ?? row.externalId).replace(/[^\w.-]+/g, '_')
    return filesOf(adapter, row).map((f) => ({ name: `${folder}/${f.filename}`, body: f.body }))
  })
  return {
    filename: 'tax-documents.zip',
    contentType: 'application/zip',
    body: zip(entries),
    count: rows.length,
  }
}

/**
 * Record what the authority answered for a document sent by hand: accepted with its stamp, or
 * rejected with the reasons (it then goes to the review queue, to fix and send again).
 */
export async function recordResult(
  ctx: TenantContext,
  id: string,
  input: {
    stamp?: string | undefined
    rejected?: boolean | undefined
    message?: string | undefined
    response?: unknown
  },
) {
  const adapter = requireAdapter(ctx)
  const row = await loadDocument(ctx, id)
  if (row.status !== 'MANUAL' && row.status !== 'PENDING' && row.status !== 'REJECTED') {
    throw new HttpError(409, 'invalid_state', `The document is already ${row.status.toLowerCase()}`)
  }
  let t: Transmission
  if (input.response !== undefined && adapter.parseResponse) {
    try {
      t = adapter.parseResponse(input.response, stored(row))
    } catch (error) {
      throw new HttpError(400, 'validation_error', message(error))
    }
  } else if (input.rejected) {
    if (!input.message) throw new HttpError(400, 'validation_error', 'Say why it was rejected')
    t = {
      status: 'REJECTED',
      message: input.message,
      signed: row.signed,
      response: input.response ?? null,
    }
  } else if (input.stamp) {
    t = {
      status: 'ACCEPTED',
      stamp: input.stamp,
      signed: row.signed ?? '',
      response: input.response ?? null,
    }
  } else {
    throw new HttpError(400, 'validation_error', 'Give the stamp, or say it was rejected and why')
  }
  if (t.status !== 'ACCEPTED' && t.status !== 'REJECTED') {
    throw new HttpError(400, 'validation_error', "That isn't an answer from the authority")
  }
  await record(ctx.db, ctx.tenantId, row, { ...t, signed: t.signed || row.signed } as Transmission)
  await audit(ctx.db as unknown as TenantTx, ctx.tenantId, {
    actor: ctx.actor,
    action: 'fiscal_document.recorded',
    subjectType: 'fiscal_document',
    subjectId: id,
    details: { status: t.status, number: row.number },
  })
  if (t.status === 'ACCEPTED') {
    await resolveReviews(ctx.db, id, ctx.actor, 'Accepted (recorded by hand)')
    const related = row.relatedId
      ? await ctx.db.fiscalDocument.findUnique({
          where: { id: row.relatedId },
          select: DOCUMENT_SELECT,
        })
      : null
    if (related && !isSaleKind(adapter, row.kind)) {
      // An event about a document (an invalidation): it's now invalidated.
      await ctx.db.fiscalDocument.update({ where: { id: related.id }, data: { status: 'VOIDED' } })
    } else if (related && related.status === 'ACCEPTED' && isInvoiceKind(adapter, row.kind)) {
      // A replacement (reissue): now invalidate the original, naming it.
      const replacement = await ctx.db.fiscalDocument.findUniqueOrThrow({
        where: { id },
        select: DOCUMENT_SELECT,
      })
      await invalidateRow(ctx, related, {
        reason: 'error',
        replacement: stored(replacement),
        note: null,
      })
    }
  }
  return getFiscalDocument(ctx, id)
}

/** Test environment only: treat the authority as down for a while, to practise contingency. */
export async function simulateOutage(ctx: TenantContext, minutes: number) {
  requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  if (!row) throw notFound('Tax documents')
  if (row.production) {
    throw new HttpError(
      409,
      'invalid_state',
      'Outages can only be simulated in the test environment',
    )
  }
  await ctx.db.fiscalAccount.update({
    where: { id: row.id },
    data: { outageUntil: minutes > 0 ? new Date(Date.now() + minutes * 60_000) : null },
  })
  return getFiscalAccount(ctx)
}

/** Send what's due and work through contingency for this business now, instead of waiting. */
export async function sweepNow(ctx: TenantContext) {
  requireAdapter(ctx)
  const pending = await ctx.db.fiscalDocument.findMany({
    where: { status: 'PENDING' },
    orderBy: { issuedAt: 'asc' },
    take: 50,
    select: { id: true },
  })
  for (const { id } of pending) {
    await ctx.db.fiscalDocument.update({ where: { id }, data: { nextAttemptAt: null } })
    await transmitDocument(ctx.db, ctx, id)
  }
  await resolveContingency(ctx.db, ctx, ctx.tenantId)
  return getFiscalAccount(ctx)
}

/** The files the adapter attaches to an emailed receipt for a document, once it's valid. */
export async function receiptAttachments(db: TenantDb, services: FiscalServices, id: string) {
  const adapter = services.fiscal
  if (!adapter?.attachments) return []
  const row = await db.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT })
  if (!row || (row.status !== 'ACCEPTED' && row.status !== 'CONTINGENCY')) return []
  const account = await accountForSending(db, services)
  if (!account) return []
  return adapter.attachments(stored(row), account)
}

export type { DocumentRow }
