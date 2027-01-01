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
  Transmission,
} from '../fiscal.js'
import { FiscalError } from '../fiscal.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import { storableAnswer, storableText } from '../lib/storable.js'
import { zip } from '../lib/zip.js'
import type { TenantContext, TenantTx } from '../types.js'
import { audit } from './audit.js'
import { allocate, storedDiscountSelect } from './discounts.js'
import {
  ACCOUNT_SELECT,
  type AccountRow,
  assertSameEnvironment,
  authorityFor,
  closeWaitingTests,
  type Environment,
  inEnvironment,
  lockAccount,
  nextInSequence,
  sameEnvironment,
  startProductionNumbers,
  stored,
  WAITING,
} from './fiscal-environment.js'

/** What the fiscal flow needs outside a request (the queue consumer, the sweep). */
export interface FiscalServices {
  fiscal: FiscalAdapter | null
  encryptionKey: string | null
}

type Db = TenantDb | TenantTx

/** What work on a document needs: a request's context, or the queue consumer's and the sweep's. */
export type FiscalContext = Pick<
  TenantContext,
  'tenantId' | 'db' | 'actor' | 'fiscal' | 'encryptionKey'
>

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
        // Not when the account changed environment in the meantime: a sign-in belongs to one.
        await db.fiscalAccount.updateMany({
          where: { id: row.id, ...inEnvironment(row) },
          data: { session, sessionExpiresAt: row.sessionExpiresAt },
        })
      },
    },
  }
}

async function accountRow(db: Db) {
  return db.fiscalAccount.findFirst({ select: ACCOUNT_SELECT })
}

/** Test environment only: the authority is treated as unreachable until then. */
const inOutage = (row: Pick<AccountRow, 'production' | 'outageUntil'>) =>
  !row.production && !!row.outageUntil && row.outageUntil.getTime() > Date.now()

function requireAdapter(ctx: Pick<TenantContext, 'fiscal'>) {
  if (!ctx.fiscal) throw notFound('Tax documents')
  return ctx.fiscal
}

const message = (error: unknown) =>
  storableText(error instanceof Error ? error.message : String(error))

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
    manualCount: connected
      ? await ctx.db.fiscalDocument.count({ where: { ...inEnvironment(row), status: 'MANUAL' } })
      : 0,
    waitingTestDocuments:
      row && !row.production ? await countWaiting(ctx.db, { production: false }) : 0,
  }
}

const countWaiting = (db: Db, environment: Environment) =>
  db.fiscalDocument.count({
    where: { ...inEnvironment(environment), status: { in: [...WAITING] } },
  })

/** Accepted test documents per kind, against what the adapter says the authority requires. */
async function testProgress(ctx: TenantContext, adapter: FiscalAdapter) {
  const required = adapter.testRequirements ?? []
  if (required.length === 0) return []
  const counts = await ctx.db.fiscalDocument.groupBy({
    by: ['kind'],
    where: {
      ...inEnvironment({ production: false }),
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

/**
 * Connect the account or change its settings. A change to production closes the test documents
 * that still wait; a change back to test is refused while production documents wait, and makes a
 * review item for each replaced document whose invalidation isn't confirmed. Without `production`
 * in the settings, the account keeps its environment.
 */
export async function setupFiscalAccount(ctx: TenantContext, settings: Record<string, unknown>) {
  const adapter = requireAdapter(ctx)
  const row = await accountRow(ctx.db)
  const current = row && row.adapter === adapter.id ? row : null
  const { transmission: wanted, ...rest } = settings
  if (wanted !== undefined && wanted !== 'automatic' && wanted !== 'manual') {
    throw new HttpError(400, 'validation_error', 'Transmission is automatic or manual')
  }
  const given = rest.production !== undefined
  if (given && typeof rest.production !== 'boolean') {
    throw new HttpError(400, 'validation_error', 'Production is true or false')
  }
  let result: Awaited<ReturnType<FiscalAdapter['setup']>>
  try {
    result = await adapter.setup(
      given || !row ? rest : { ...rest, production: row.production },
      current ? accountContext(ctx.db, current, ctx.encryptionKey) : null,
    )
  } catch (error) {
    throw new HttpError(400, 'validation_error', message(error))
  }
  let newCredentials: string | null = null
  if (result.secrets) {
    const merged = {
      ...(current
        ? await accountContext(ctx.db, current, ctx.encryptionKey)
            .secrets()
            .catch(() => ({}))
        : {}),
      ...result.secrets,
    }
    newCredentials = await encryptSecret(JSON.stringify(merged), ctx.encryptionKey)
  }
  const closed = await ctx.db.$transaction(async (tx) => {
    // Waits for the sales and changes that are open, then decides from the account as it is now.
    const locked = await lockAccount(tx, ctx.tenantId, 'update')
    const same = locked && locked.adapter === adapter.id ? locked : null
    const production = given || !locked ? result.production : locked.production
    const transmission = wanted ?? (same?.transmission === 'manual' ? 'manual' : 'automatic')
    if (locked?.production && !production) {
      const waiting = await countWaiting(tx, locked)
      if (waiting > 0) {
        throw new HttpError(
          409,
          'invalid_state',
          waiting === 1
            ? '1 production document still waits to be sent. Send it or record its result, then switch to test.'
            : `${waiting} production documents still wait to be sent. Send them or record their results, then switch to test.`,
        )
      }
    }
    if (locked?.production && !production) await reviewReplacedOriginals(tx, adapter, ctx.tenantId)
    const closedTests = locked && production ? await closeWaitingTests(tx, ctx.actor) : 0
    if (production) await resumeRefunds(tx)
    if (locked && !locked.production && production) await startProductionNumbers(tx, ctx.tenantId)
    const data = {
      adapter: adapter.id,
      config: result.config as Prisma.InputJsonValue,
      credentials: newCredentials ?? same?.credentials ?? null,
      production,
      transmission,
      ...(production ? { outageUntil: null } : {}),
      status: 'ACTIVE' as const,
      // A new password or environment needs a new sign-in.
      session: null,
      sessionExpiresAt: null,
    }
    if (locked) await tx.fiscalAccount.update({ where: { id: locked.id }, data })
    else await tx.fiscalAccount.create({ data: { id: uuidv7(), tenantId: ctx.tenantId, ...data } })
    // Back to automatic: documents waiting to be sent by hand go out with the next sweep.
    if (transmission === 'automatic' && same?.transmission === 'manual') {
      await tx.fiscalDocument.updateMany({
        where: {
          ...inEnvironment({ production }),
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
        production,
        transmission,
        newSecrets: Object.keys(result.secrets ?? {}),
        closedTestDocuments: closedTests,
      },
    })
    return closedTests
  })
  return { ...(await getFiscalAccount(ctx)), closedTestDocuments: closed }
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

/**
 * When the order got its first document, as it completed; null before that. Refunds before it
 * corrected the payments of an open order; later ones are refunds of the sale, with their own
 * documents. To compare with a refund, take its `updatedAt`: when it succeeded.
 */
async function documentedAt(db: Db, orderId: string): Promise<Date | null> {
  const first = await db.fiscalDocument.findFirst({
    where: { orderId },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  })
  return first?.createdAt ?? null
}

/** A completed order as the adapter sees it: the full sale, whatever was refunded since. */
async function saleOf(tx: Db, orderId: string, taxProfileId: string | null): Promise<FiscalSale> {
  const since = await documentedAt(tx, orderId)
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
      discounts: { where: { removedAt: null }, select: storedDiscountSelect },
      lines: {
        orderBy: [{ addedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          lineTotalMinor: true,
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
          refunds: {
            where: { status: 'SUCCESS', ...(since ? { updatedAt: { lt: since } } : {}) },
            select: { amountMinor: true },
          },
        },
      },
    },
  })
  const discounted = allocate(order.lines, order.discounts).byLine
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
  if (!ctx.fiscal) return null
  const row = await lockAccount(tx, ctx.tenantId, 'share')
  if (row?.status !== 'ACTIVE' || row.adapter !== ctx.fiscal.id) return null
  const at = new Date()
  const sale = await saleOf(tx, orderId, null)
  let issued: IssuedDocument
  try {
    issued = await ctx.fiscal.issue(sale, accountContext(tx, row, ctx.encryptionKey), {
      sequence: (key) => nextInSequence(tx, ctx.tenantId, row, key),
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
      production: row.production,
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

/**
 * Change tax documents under the account's lock (see `lockAccount`), e.g. to record an answer.
 * `account` is the account as it is now: it may have changed since the document was sent.
 */
function underAccount<T>(
  db: TenantDb,
  tenantId: string,
  change: (tx: TenantTx, account: AccountRow | null) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => change(tx, await lockAccount(tx, tenantId, 'share')))
}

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
  /** Only an open item with the same reason counts (this one must not be lost behind another). */
  { perReason = false } = {},
) {
  const open = await db.reviewItem.count({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId,
      status: 'OPEN',
      ...(perReason ? { details: { path: ['reason'], equals: String(details.reason) } } : {}),
    },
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

/**
 * Record the authority's answer, on the document as it was when it was sent: when its status
 * changed in the meantime (closed, or answered already), nothing is recorded. Returns the new
 * status, or null. Call it under the account's lock.
 *
 * The answer about an invoice can also make its order's refunds due. The document is written
 * first and the order read second; with `markRefundsDue` locking the same documents, a refund at
 * the same moment is seen here or there.
 */
async function record(
  tx: TenantTx,
  adapter: FiscalAdapter,
  tenantId: string,
  row: DocumentRow,
  t: Transmission,
  /** For an invalidation: the document it's about. A refusal's review item is that document's. */
  original?: DocumentRow,
) {
  const attempts = row.attempts + 1
  const orderId = isInvoiceKind(adapter, row.kind) ? row.orderId : null
  if (orderId) await lockDocuments(tx, tenantId, orderId)
  if (t.status === 'ACCEPTED') {
    const { count } = await tx.fiscalDocument.updateMany({
      where: { id: row.id, status: row.status },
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
    if (count === 0) return null
    if (orderId) await dueIfRefunded(tx, adapter, orderId)
    return 'ACCEPTED' as const
  }
  if (t.status === 'REJECTED') {
    const { count } = await tx.fiscalDocument.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status: 'REJECTED',
        signed: t.signed,
        response: t.response as Prisma.InputJsonValue,
        attempts,
        nextAttemptAt: null,
        lastError: t.message.slice(0, 1000),
      },
    })
    if (count === 0) return null
    if (original) {
      if (original.status === 'ACCEPTED') {
        await reviewInvalidation(
          tx,
          original,
          t.alreadyInvalidated === 'unclear'
            ? unclearText(original, null, t.message)
            : refusedText(original, t.message),
        )
      }
      return 'REJECTED' as const
    }
    await reviewOnce(tx, tenantId, row.id, {
      message: `Tax document ${row.number ?? row.externalId} was rejected: ${t.message}`,
      reason: 'rejected',
      orderId: row.orderId,
      documentId: row.id,
      response: t.response as Prisma.InputJsonValue,
    })
    // A rejected replacement: the refunds belong to the original again.
    if (orderId) await dueIfRefunded(tx, adapter, orderId)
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
  if (row?.status !== 'PENDING') return row?.status ?? null
  const sending = await sendingAccount(db, services)
  if (!sending) return 'PENDING'
  const { account } = sending
  // Left from the account's other environment: it isn't sent, and doesn't count as an attempt.
  if (!sameEnvironment(account, row)) return row.status
  if (!(await claim(db, id))) return 'PENDING'
  const authority = authorityFor(adapter, account)

  /** Write an outcome on the document while it's still pending; true when it was. */
  const write = (data: Prisma.FiscalDocumentUpdateManyMutationInput, review?: string) =>
    underAccount(db, row.tenantId, async (tx) => {
      const { count } = await tx.fiscalDocument.updateMany({
        where: { id, status: row.status },
        data,
      })
      if (count === 0) return false
      if (review !== undefined) {
        await reviewOnce(tx, row.tenantId, row.id, {
          message: `Tax document ${row.number ?? row.externalId} couldn't be sent: ${review}`,
          reason: 'send_failed',
          orderId: row.orderId,
          documentId: row.id,
        })
      }
      return true
    })
  /** Its status changed while it was on its way: what it is now. */
  const now = async () =>
    (await db.fiscalDocument.findUnique({ where: { id }, select: { status: true } }))?.status ??
    null

  // Manual transmission: sign it and leave it for someone to send by hand.
  if (sending.row.transmission === 'manual') {
    const signed = await authority.sign(row)
    const waits = await write({ status: 'MANUAL', signed, nextAttemptAt: null, lastError: null })
    return waits ? 'MANUAL' : now()
  }

  let t: Transmission
  try {
    t = inOutage(sending.row)
      ? { status: 'UNREACHABLE', message: 'Simulated outage (test environment)', signed: null }
      : await authority.transmit(row)
  } catch (error) {
    // Not an outage (e.g. refused credentials): keep it pending and try again later.
    const kept = await write(
      {
        attempts: row.attempts + 1,
        nextAttemptAt: new Date(Date.now() + retryIn(row.attempts)),
        lastError: message(error).slice(0, 1000),
      },
      row.attempts + 1 >= 3 ? message(error) : undefined,
    )
    return kept ? 'PENDING' : now()
  }
  if (t.status === 'ACCEPTED' || t.status === 'REJECTED') {
    const answer = t
    return (
      (await underAccount(db, row.tenantId, (tx) =>
        record(tx, adapter, row.tenantId, row, answer),
      )) ?? now()
    )
  }

  if (t.status === 'UNREACHABLE' && adapter.contingency && isSaleKind(adapter, row.kind)) {
    const deferred = await authority.defer(row)
    const waits = await write({
      status: 'CONTINGENCY',
      document: deferred.document as Prisma.InputJsonValue,
      signed: null,
      attempts: row.attempts + 1,
      nextAttemptAt: null,
      lastError: t.message.slice(0, 1000),
    })
    return waits ? 'CONTINGENCY' : now()
  }
  const kept = await write({
    attempts: row.attempts + 1,
    nextAttemptAt: new Date(Date.now() + retryIn(row.attempts)),
    lastError: t.status === 'UNREACHABLE' ? t.message.slice(0, 1000) : null,
  })
  return kept ? 'PENDING' : now()
}

/** The account documents are sent with: active, or turned off (issued documents still go). */
async function sendingAccount(db: Db, services: FiscalServices) {
  if (!services.fiscal) return null
  const row = await accountRow(db)
  if (!row || row.adapter !== services.fiscal.id) return null
  return { row, account: accountContext(db, row, services.encryptionKey) }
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
  if (!adapter?.contingency) return
  const sending = await sendingAccount(db, services)
  if (!sending || inOutage(sending.row) || sending.row.transmission === 'manual') return
  const authority = authorityFor(adapter, sending.account)
  const here = inEnvironment(sending.account)

  // 1. Report documents not yet reported (by store: an event belongs to one establishment).
  const unreported = await db.fiscalDocument.findMany({
    where: { ...here, status: 'CONTINGENCY', contingencyId: null },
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
    let result: Awaited<ReturnType<typeof authority.report>>
    try {
      result = await authority.report(docs, { from: first.issuedAt, to: last.issuedAt })
    } catch (error) {
      console.error('tala: contingency report failed', error)
      continue
    }
    if (result.transmission.status === 'UNREACHABLE') continue
    const eventId = uuidv7()
    const accepted = result.transmission.status === 'ACCEPTED'
    await underAccount(db, tenantId, async (tx, now) => {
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
          where: {
            id: { in: docs.map((d) => d.id) },
            status: 'CONTINGENCY',
            contingencyId: null,
          },
          data: { contingencyId: eventId },
        })
      } else if (
        result.transmission.status === 'REJECTED' &&
        // The account changed to production: its documents are closed, and nobody can fix it.
        now &&
        sameEnvironment(now, sending.account)
      ) {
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
    where: { ...here, status: 'CONTINGENCY', contingencyId: { not: null }, batch: null },
    orderBy: { issuedAt: 'asc' },
    take: 100,
    select: DOCUMENT_SELECT,
  })
  if (toSend.length > 0) {
    try {
      const sent = await authority.sendBatch(toSend)
      await underAccount(db, tenantId, async (tx) => {
        for (const d of toSend) {
          await tx.fiscalDocument.updateMany({
            where: { id: d.id, status: 'CONTINGENCY', batch: null },
            data: { batch: sent.batch, signed: sent.signed[d.id] ?? null },
          })
        }
      })
    } catch (error) {
      console.error('tala: contingency batch failed', error)
    }
  }

  // 3. Collect batch results.
  const batches = await db.fiscalDocument.findMany({
    where: { ...here, status: 'CONTINGENCY', batch: { not: null } },
    select: { batch: true },
    distinct: ['batch'],
    take: 20,
  })
  for (const { batch } of batches) {
    if (!batch) continue
    const docs = await db.fiscalDocument.findMany({
      where: { ...here, batch, status: 'CONTINGENCY' },
      select: DOCUMENT_SELECT,
    })
    const results = await authority.batchResults(batch, docs).catch(() => null)
    if (!results) continue
    for (const d of docs) {
      const t = results[d.externalId]
      if (!t) continue
      const answer = { ...t, signed: t.signed || d.signed } as Transmission
      await underAccount(db, tenantId, (tx) => record(tx, adapter, tenantId, d, answer))
    }
  }
}

/**
 * Close the test documents that still wait in an account that is in production: they were left by
 * a change made before Tala closed them at the change, or while it was deployed.
 */
async function closeStragglers(
  db: TenantDb,
  adapter: FiscalAdapter,
  tenantId: string,
  actor: string,
) {
  await underAccount(db, tenantId, async (tx, account) => {
    if (!account?.production || account.adapter !== adapter.id) return
    const closed = await closeWaitingTests(tx, actor)
    if (closed === 0) return
    await audit(tx, tenantId, {
      actor,
      action: 'fiscal_account.updated',
      subjectType: 'tenant',
      subjectId: tenantId,
      details: { adapter: adapter.id, production: true, closedTestDocuments: closed },
    })
  })
}

/**
 * Send what's due and work through contingencies, in every business (for a Cron Trigger, e.g.
 * every 10 minutes next to `sweepCheckouts`). Pass the app's fiscal adapter and encryption key.
 */
export async function sweepFiscal(db: TalaDb, services: FiscalServices) {
  const adapter = services.fiscal
  if (!adapter) return { sent: 0 }
  const now = new Date()
  const left = await db.client.fiscalAccount.findMany({
    where: {
      adapter: adapter.id,
      production: true,
      tenant: {
        fiscalDocuments: {
          some: { ...inEnvironment({ production: false }), status: { in: [...WAITING] } },
        },
      },
    },
    select: { tenantId: true },
    take: 100,
  })
  for (const { tenantId } of left) {
    await closeStragglers(db.forTenant(tenantId), adapter, tenantId, 'system')
  }

  // Businesses with something this sweep can do. Found through the account: documents of its other
  // environment, and contingencies that wait for a person or an outage, don't take up the limit.
  const pending = {
    status: 'PENDING' as const,
    OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
  }
  const due = await db.client.fiscalAccount.findMany({
    where: {
      adapter: adapter.id,
      OR: [{ production: true }, { production: false }].flatMap((environment) => [
        {
          ...environment,
          tenant: { fiscalDocuments: { some: { ...inEnvironment(environment), ...pending } } },
        },
        {
          ...environment,
          tenant: {
            fiscalDocuments: {
              some: { ...inEnvironment(environment), ...refundsDue(adapter, now) },
            },
          },
        },
        {
          ...environment,
          transmission: 'automatic',
          ...(environment.production
            ? {}
            : { OR: [{ outageUntil: null }, { outageUntil: { lte: now } }] }),
          tenant: {
            fiscalDocuments: {
              some: { ...inEnvironment(environment), status: 'CONTINGENCY' as const },
            },
          },
        },
      ]),
    },
    select: { tenantId: true, production: true },
    take: 100,
  })
  let sent = 0
  for (const account of due) {
    const { tenantId } = account
    const tdb = db.forTenant(tenantId)
    const documents = await tdb.fiscalDocument.findMany({
      where: { ...inEnvironment(account), ...pending },
      orderBy: { issuedAt: 'asc' },
      take: 50,
      select: { id: true },
    })
    for (const { id } of documents) {
      if ((await transmitDocument(tdb, services, id)) === 'ACCEPTED') sent++
    }
    await resolveContingency(tdb, services, tenantId)
    await sweepRefunds({ tenantId, db: tdb, actor: 'system', ...services })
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
  production: boolean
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
    production: row.production,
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

const notSetUp = () => new HttpError(409, 'invalid_state', 'Set up tax documents first')

async function requireAccount(ctx: FiscalContext) {
  const sending = await sendingAccount(ctx.db, ctx)
  if (!sending) throw notSetUp()
  return sending
}

/** The account to change a document with: a 409 when the document isn't in its environment. */
async function requireAccountFor(ctx: FiscalContext, doc: Environment) {
  const sending = await requireAccount(ctx)
  assertSameEnvironment(sending.account, doc)
  return sending
}

/** The same, locked and checked again as it is now: for the transaction that makes the change. */
async function lockAccountFor(ctx: FiscalContext, tx: TenantTx, doc: Environment) {
  const row = await lockAccount(tx, ctx.tenantId, 'share')
  if (!row || row.adapter !== ctx.fiscal?.id) throw notSetUp()
  assertSameEnvironment(row, doc)
  return { row, account: accountContext(tx, row, ctx.encryptionKey) }
}

async function resolveReviews(
  db: Db,
  documentId: string,
  actor: string,
  note: string,
  /** Only the items with this reason. */
  reason?: string,
) {
  await db.reviewItem.updateMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId: documentId,
      status: 'OPEN',
      ...(reason ? { details: { path: ['reason'], equals: reason } } : {}),
    },
    data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: actor, resolution: { note } },
  })
}

// ── a replaced original without a confirmed invalidation ─────────────────────

/** The reason of the review item for a replaced document that Tala can't say is invalidated. */
const ORIGINAL_VALID = 'original_still_valid'

type Named = Pick<DocumentRow, 'number' | 'externalId'>

/**
 * For the review item and for the answer to whoever asked for the replacement. It says only what
 * Tala knows: the authority can have accepted an invalidation whose answer was lost.
 */
function originalValidText(original: Named, replacement: Named & Pick<DocumentRow, 'status'>) {
  const old = original.number ?? original.externalId
  const by = replacement.number ?? replacement.externalId
  const stands = replacement.status === 'ACCEPTED'
  return [
    `Tax document ${by} replaced ${old} and was accepted, but Tala has no confirmation that ${old} was invalidated.`,
    stands
      ? `If ${old} is still valid, the sale counts more than once.`
      : `${by} was invalidated later.`,
    `First look up ${old} at the tax authority. Then switch tax documents to production.`,
    `If ${old} is valid${stands ? '' : ' and the sale was undone'}, invalidate it from its order.`,
    `If ${old} is already invalidated, set Sending to by hand, invalidate ${old} from its order, record the authority's stamp, then set Sending back.`,
  ].join(' ')
}

/**
 * The account changes to test: a replaced document whose invalidation isn't confirmed can't be
 * finished there, and nothing else would say so. Make one review item for each. Call it under the
 * account's exclusive lock: then no change falls between the two steps of a reissue without being
 * seen, and no other change makes the same items. Sales wait for that lock, so the number of
 * queries doesn't depend on the number of documents. If the invalidation is already on its way and
 * the authority accepts it, `originalInvalidated` closes the item.
 */
async function reviewReplacedOriginals(tx: TenantTx, adapter: FiscalAdapter, tenantId: string) {
  const sales = {
    ...inEnvironment({ production: true }),
    kind: { in: Object.keys(adapter.kinds) },
  }
  const replacements = await tx.fiscalDocument.findMany({
    where: {
      ...sales,
      relatedId: { not: null },
      // Invalidated replacements were accepted first; they count.
      OR: [{ status: 'ACCEPTED' }, { status: 'VOIDED', stamp: { not: null } }],
    },
    orderBy: { issuedAt: 'asc' },
    select: { relatedId: true, id: true, number: true, externalId: true, status: true },
  })
  // A replacement can be replaced too. For each document, the one to name is the newest valid one
  // after it in the chain, or the newest if none is valid: later ones overwrite earlier ones.
  const replaces = new Map(replacements.map((r) => [r.id, r.relatedId]))
  const replacedBy = new Map<string, (typeof replacements)[number]>()
  for (const status of ['VOIDED', 'ACCEPTED'] as const) {
    for (const r of replacements.filter((r) => r.status === status)) {
      for (let id = r.relatedId; id; id = replaces.get(id) ?? null) replacedBy.set(id, r)
    }
  }
  const originals = await tx.fiscalDocument.findMany({
    where: { ...sales, status: 'ACCEPTED', id: { in: [...replacedBy.keys()] } },
    select: { id: true, number: true, externalId: true, orderId: true },
  })
  const open = await tx.reviewItem.findMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      status: 'OPEN',
      details: { path: ['reason'], equals: ORIGINAL_VALID },
    },
    select: { subjectId: true },
  })
  const known = new Set(open.map((item) => item.subjectId))
  await tx.reviewItem.createMany({
    data: originals.flatMap((original) => {
      const replacement = replacedBy.get(original.id)
      if (!replacement || known.has(original.id)) return []
      return {
        id: uuidv7(),
        tenantId,
        kind: 'FISCAL' as const,
        subjectType: 'fiscal_document',
        subjectId: original.id,
        details: {
          message: originalValidText(original, replacement),
          reason: ORIGINAL_VALID,
          orderId: original.orderId,
          documentId: original.id,
          replacementId: replacement.id,
        },
      }
    }),
  })
}

/**
 * A document is invalidated at the authority: it's void, and nobody has to do it any more. Call it
 * under the account's lock, with the order's documents locked.
 */
async function originalInvalidated(
  tx: TenantTx,
  adapter: FiscalAdapter,
  original: Pick<DocumentRow, 'id' | 'kind' | 'orderId'>,
  actor: string,
) {
  const { id, orderId } = original
  await tx.fiscalDocument.updateMany({
    where: { id, status: 'ACCEPTED' },
    data: { status: 'VOIDED', nextAttemptAt: null },
  })
  await resolveReviews(tx, id, actor, 'The original was invalidated', ORIGINAL_VALID)
  for (const reason of [OTHER_ENVIRONMENT, INVALIDATION_REJECTED, INVALIDATION_FAILED]) {
    await resolveReviews(tx, id, actor, 'The document was invalidated', reason)
  }
  if (!orderId || !isInvoiceKind(adapter, original.kind)) return
  // The sale is undone: no partial refund of it waits for a person any more.
  if (leftOfSale(await paidFor(tx, orderId)) <= 0) {
    const voided = await tx.fiscalDocument.findMany({
      where: { orderId, status: 'VOIDED', kind: { in: Object.keys(adapter.kinds) } },
      select: { id: true },
    })
    for (const doc of voided) {
      await resolveReviews(tx, doc.id, actor, 'The sale was refunded in full', PARTIAL_REFUND)
    }
  }
  // The refunds belong to the order's other valid invoice now, if it has one: e.g. the original,
  // when its replacement was invalidated first.
  await dueIfRefunded(tx, adapter, orderId)
}

/**
 * The second step of a reissue. When it fails because the account changed to test, or after such a
 * change, the answer says what the review item says: what to do about the original.
 */
async function invalidateReplaced(
  ctx: TenantContext,
  original: DocumentRow,
  replacement: DocumentRow,
  note: string | null,
) {
  try {
    await invalidateRow(
      ctx,
      original,
      { reason: 'error', replacement, note },
      {
        automatic: true,
        why: `Document replaced by ${replacement.number ?? replacement.externalId}`,
      },
    )
  } catch (error) {
    if (error instanceof InvalidationTaken) {
      // A refund's worker invalidates the original, or did. If it fails, the sweep goes on.
      await underAccount(ctx.db, ctx.tenantId, async (tx) => {
        if (original.orderId) await lockDocuments(tx, ctx.tenantId, original.orderId)
        const doc = await tx.fiscalDocument.findUnique({
          where: { id: original.id },
          select: { status: true, nextAttemptAt: true },
        })
        if (doc?.status !== 'ACCEPTED') return
        const held = heldUntil(doc.nextAttemptAt)
        await tx.fiscalDocument.update({
          where: { id: original.id },
          data: { nextAttemptAt: new Date(held === null ? Date.now() : held + 1) },
        })
      })
      return
    }
    if (!(error instanceof HttpError)) throw error
    const open = await ctx.db.reviewItem.count({
      where: {
        kind: 'FISCAL',
        subjectType: 'fiscal_document',
        subjectId: original.id,
        status: 'OPEN',
        details: { path: ['reason'], equals: ORIGINAL_VALID },
      },
    })
    if (open === 0) throw error
    const text = originalValidText(original, replacement)
    throw new HttpError(
      error.status,
      error.code,
      error.code === 'invalid_state' ? text : `${error.message.replace(/\.$/, '')}. ${text}`,
    )
  }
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
  await requireAccountFor(ctx, row)
  if (row.status !== 'REJECTED') {
    throw new HttpError(409, 'invalid_state', 'Only rejected documents can be sent again')
  }
  if (!row.orderId)
    throw new HttpError(409, 'invalid_state', 'Only sale documents can be sent again')
  const orderId = row.orderId
  await ctx.db.$transaction(async (tx) => {
    const { row: locked, account } = await lockAccountFor(ctx, tx, row)
    if (input.taxProfileId !== undefined) {
      await tx.order.update({ where: { id: orderId }, data: { taxProfileId: input.taxProfileId } })
    }
    const sale = await saleOf(tx, orderId, null)
    let issued: IssuedDocument
    try {
      issued = await adapter.issue(sale, account, {
        sequence: (key) => nextInSequence(tx, ctx.tenantId, locked, key),
        identity: { number: row.number, externalId: row.externalId },
        at: row.issuedAt,
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(422, 'fiscal_error', message(error))
    }
    if (issued.kind !== row.kind) {
      throw new HttpError(
        409,
        'invalid_state',
        'The document type changed; reissue it instead of sending it again',
      )
    }
    const { count } = await tx.fiscalDocument.updateMany({
      where: { id, status: 'REJECTED' },
      data: {
        document: issued.document as Prisma.InputJsonValue,
        qrUrl: issued.qrUrl,
        meta: (issued.meta ?? {}) as Prisma.InputJsonValue,
        status: 'PENDING',
        signed: null,
        nextAttemptAt: null,
        lastError: null,
        ...(sale.taxProfile
          ? input.taxProfileId
            ? { taxProfileId: input.taxProfileId }
            : {}
          : { taxProfileId: null }),
      },
    })
    if (count === 0) {
      throw new HttpError(409, 'invalid_state', 'Only rejected documents can be sent again')
    }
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

/** Nothing to ask the authority: the document is void, or another worker or a person is at it. */
class InvalidationTaken extends HttpError {
  constructor(text: string) {
    super(409, 'invalid_state', text)
  }
}

/** Until when another worker holds an accepted document, or null when it's free. */
function heldUntil(nextAttemptAt: Date | null) {
  const until = nextAttemptAt?.getTime() ?? 0
  const now = Date.now()
  return until > now && until <= now + LEASE_MS ? until : null
}

interface InvalidationOptions {
  /** The caller's lease on the document (`settleRefunds`); without one, this takes its own. */
  lease?: Date
  /** Tala asks, not a person: don't when an invalidation waits to be sent by hand. */
  automatic?: boolean
  /** Starts the review item about an unclear answer, e.g. "Order refunded in full". */
  why?: string
}

/**
 * Hold a document before the authority is asked to invalidate it: by a refund, a reissue or a
 * person, one at a time. It can still be asked again after a refusal: e.g. a reissue names a
 * replacement that a refund invalidates at that moment. Returns the lease, and what was there
 * before it. Throws `InvalidationTaken` when there's nothing to ask.
 */
async function holdDocument(
  ctx: FiscalContext,
  adapter: FiscalAdapter,
  row: DocumentRow,
  { lease, automatic }: InvalidationOptions,
) {
  return ctx.db.$transaction(async (tx) => {
    await lockAccountFor(ctx, tx, row)
    if (row.orderId) await lockDocuments(tx, ctx.tenantId, row.orderId)
    const doc = await tx.fiscalDocument.findUnique({
      where: { id: row.id },
      select: { status: true, nextAttemptAt: true },
    })
    if (doc?.status !== 'ACCEPTED') {
      throw new InvalidationTaken('Only accepted sale documents can be invalidated')
    }
    const before = doc.nextAttemptAt
    if (lease ? before?.getTime() !== lease.getTime() : heldUntil(before) !== null) {
      throw new InvalidationTaken(
        'Tala is updating this document at the tax authority. Wait two minutes, then reload it.',
      )
    }
    if (automatic) {
      const events = await tx.fiscalDocument.findMany({
        where: { relatedId: row.id, status: 'MANUAL' },
        select: { kind: true },
      })
      if (events.some((e) => !isSaleKind(adapter, e.kind))) {
        throw new InvalidationTaken('An invalidation of this document waits to be sent by hand')
      }
    }
    if (lease) return { lease, before }
    const own = new Date(Date.now() + LEASE_MS)
    await tx.fiscalDocument.update({ where: { id: row.id }, data: { nextAttemptAt: own } })
    return { lease: own, before }
  })
}

/** What a person does about a document that the authority didn't invalidate. */
const invalidationSteps = (name: string) =>
  [
    `Look up ${name} at the tax authority.`,
    `If it's still valid, correct the cause and invalidate it from its order.`,
    `If it's already invalidated, set Sending to by hand, invalidate ${name} from its order, record the authority's stamp, then set Sending back.`,
  ].join(' ')

const refusedText = (doc: Pick<DocumentRow, 'number' | 'externalId'>, answer: string) => {
  const name = doc.number ?? doc.externalId
  return `The tax authority refused to invalidate ${name}: ${answer}. ${invalidationSteps(name)}`
}

/** The authority says that a document is invalidated, and that doesn't prove it's `doc`. */
const unclearText = (
  doc: Pick<DocumentRow, 'number' | 'externalId'>,
  replacement: Pick<DocumentRow, 'number' | 'externalId'> | null,
  answer: string,
) => {
  const name = doc.number ?? doc.externalId
  const which = replacement
    ? `and that can be ${name} or ${replacement.number ?? replacement.externalId}`
    : `but not clearly that it's ${name}`
  return `Tala can't confirm that ${name} is invalidated. The tax authority says that a document is invalidated, ${which}: ${answer}. ${invalidationSteps(name)}`
}

/** The review item for a refused or unclear invalidation: one open one for each document. */
const reviewInvalidation = (db: Db, doc: DocumentRow, text: string) =>
  reviewOnce(
    db,
    doc.tenantId,
    doc.id,
    { message: text, reason: INVALIDATION_REJECTED, orderId: doc.orderId, documentId: doc.id },
    { perReason: true },
  )

type InvalidateRequest = Omit<InvalidationRequest, 'at' | 'replacement'> & {
  replacement: DocumentRow | null
}

async function invalidateRow(
  ctx: FiscalContext,
  row: DocumentRow,
  request: InvalidateRequest,
  options: InvalidationOptions = {},
) {
  const adapter = requireAdapter(ctx)
  const sending = await requireAccountFor(ctx, row)
  const manual = sending.row.transmission === 'manual'
  if (!manual && inOutage(sending.row)) {
    throw new HttpError(503, 'fiscal_unavailable', 'The tax authority is down (simulated outage)')
  }
  const { lease, before } = await holdDocument(ctx, adapter, row, options)
  try {
    const at = new Date()
    let result: Awaited<ReturnType<FiscalAdapter['invalidate']>>
    try {
      result = await authorityFor(adapter, sending.account).invalidate(row, {
        ...request,
        at,
        send: !manual,
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(422, 'fiscal_error', message(error))
    }
    return await recordInvalidation(ctx, adapter, row, request, at, result, options.why)
  } finally {
    // The caller clears its own lease. A changed value isn't ours: there's more to do.
    if (!options.lease) {
      await ctx.db.fiscalDocument.updateMany({
        where: { id: row.id, nextAttemptAt: lease },
        data: { nextAttemptAt: before },
      })
    }
  }
}

/** Shown on an invalidation that Tala knows only from the authority's refusal of a second one. */
const NO_STAMP =
  'The tax authority had invalidated the document already. Its first answer was lost, so there is no stamp.'

/** Record the authority's answer to an invalidation. Returns the event's id. */
async function recordInvalidation(
  ctx: FiscalContext,
  adapter: FiscalAdapter,
  row: DocumentRow,
  request: InvalidateRequest,
  at: Date,
  result: Awaited<ReturnType<FiscalAdapter['invalidate']>>,
  why?: string,
) {
  const t = result.transmission
  if (t.status === 'UNREACHABLE') {
    throw new HttpError(503, 'fiscal_unavailable', `The tax authority didn't answer: ${t.message}`)
  }
  const already = t.status === 'REJECTED' ? (t.alreadyInvalidated ?? null) : null
  const eventId = uuidv7()
  const voided = await underAccount(ctx.db, ctx.tenantId, async (tx, now) => {
    // What the authority answered is always recorded. An event that is only signed isn't: if the
    // account changed in the meantime, nobody could send it.
    if (t.status === 'NOT_SENT' && now) assertSameEnvironment(now, row)
    if (row.orderId) await lockDocuments(tx, ctx.tenantId, row.orderId)
    const original = await tx.fiscalDocument.findUnique({
      where: { id: row.id },
      select: { status: true },
    })
    // Invalidated by an event whose answer was lost: this one stands for it, without a stamp. Not
    // when that answer was recorded in the meantime; and if it arrives after all, it takes over.
    const standsIn = already === 'this' && original?.status === 'ACCEPTED'
    if (t.status === 'ACCEPTED') {
      await tx.fiscalDocument.updateMany({
        where: { relatedId: row.id, kind: result.event.kind, status: 'ACCEPTED', stamp: null },
        data: { status: 'REJECTED' },
      })
    }
    const accepted = t.status === 'ACCEPTED' || standsIn
    await tx.fiscalDocument.create({
      data: {
        id: eventId,
        tenantId: ctx.tenantId,
        storeId: row.storeId,
        kind: result.event.kind,
        number: result.event.number,
        externalId: result.event.externalId,
        document: result.event.document as Prisma.InputJsonValue,
        meta: {
          ...(result.event.meta ?? {}),
          ...(request.replacement ? { replacementId: request.replacement.id } : {}),
          ...(already ? { alreadyInvalidated: already } : {}),
        } as Prisma.InputJsonValue,
        // Manual transmission: signed, waiting to be sent by hand.
        status: accepted ? 'ACCEPTED' : t.status === 'NOT_SENT' ? 'MANUAL' : 'REJECTED',
        stamp: t.status === 'ACCEPTED' ? t.stamp : null,
        signed: t.signed,
        response: ('response' in t ? t.response : null) as Prisma.InputJsonValue,
        relatedId: row.id,
        production: row.production,
        issuedAt: at,
        acceptedAt: accepted ? at : null,
        lastError: standsIn ? NO_STAMP : t.status === 'REJECTED' ? t.message : null,
      },
    })
    if (accepted) await originalInvalidated(tx, adapter, row, ctx.actor)
    // Whoever asked, and also when nobody reads the answer: a person looks the document up.
    if (already === 'unclear' && t.status === 'REJECTED' && original?.status === 'ACCEPTED') {
      const text = unclearText(row, request.replacement, t.message)
      await reviewInvalidation(tx, row, why ? `${why}, but ${text}` : text)
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_document.invalidated',
      subjectType: 'fiscal_document',
      subjectId: row.id,
      details: {
        reason: request.reason,
        status: accepted ? 'ACCEPTED' : t.status,
        event: eventId,
        ...(already ? { alreadyInvalidated: already } : {}),
      },
    })
    return accepted || original?.status === 'VOIDED'
  })
  // Refused, but it's void: what the caller wanted is true.
  if (t.status === 'REJECTED' && !voided) {
    throw new HttpError(
      422,
      'fiscal_error',
      already
        ? unclearText(row, request.replacement, t.message)
        : `The invalidation was rejected: ${t.message}`,
    )
  }
  return eventId
}

/** The newest accepted replacement of an invoice, in its environment. */
const acceptedReplacement = (db: Db, adapter: FiscalAdapter, doc: Environment & { id: string }) =>
  db.fiscalDocument.findFirst({
    where: {
      ...inEnvironment(doc),
      relatedId: doc.id,
      status: 'ACCEPTED',
      kind: { in: Object.keys(adapter.kinds) },
    },
    orderBy: { issuedAt: 'desc' },
    select: DOCUMENT_SELECT,
  })

/**
 * Invalidate an accepted document: because the sale was undone (refunded in full), or because it
 * was replaced. With an accepted replacement in its environment (the newest, if there are more) the
 * authority gets what the second step of a reissue sends: reason `error`, naming the replacement.
 */
export async function invalidateDocument(
  ctx: TenantContext,
  id: string,
  input: { note?: string | null } = {},
) {
  const row = await loadDocument(ctx, id)
  if (ctx.fiscal) await requireAccountFor(ctx, row)
  if (row.status !== 'ACCEPTED' || !ctx.fiscal || !isSaleKind(ctx.fiscal, row.kind)) {
    throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be invalidated')
  }
  const replacement = await acceptedReplacement(ctx.db, ctx.fiscal, row)
  await invalidateRow(ctx, row, {
    reason: replacement ? 'error' : 'rescinded',
    replacement,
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
  await requireAccountFor(ctx, row)
  if (row.status !== 'ACCEPTED' || !row.orderId || !isInvoiceKind(adapter, row.kind)) {
    throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be reissued')
  }
  const orderId = row.orderId
  const newId = uuidv7()
  await ctx.db.$transaction(async (tx) => {
    const { row: locked, account } = await lockAccountFor(ctx, tx, row)
    if (input.taxProfileId !== undefined) {
      await tx.order.update({ where: { id: orderId }, data: { taxProfileId: input.taxProfileId } })
    }
    // The replacement shows the full sale and gets its own notes for the refunds; the original's
    // would stay behind, about a document that isn't valid any more.
    await lockDocuments(tx, ctx.tenantId, orderId)
    const notes = await tx.fiscalDocument.findMany({
      where: {
        relatedId: id,
        kind: { in: Object.keys(adapter.adjustmentKinds ?? {}) },
        status: { notIn: ['REJECTED', 'VOIDED', 'CLOSED'] },
      },
      select: { meta: true },
    })
    if (notes.some((note) => refundOf(note.meta))) {
      throw new HttpError(
        409,
        'invalid_state',
        'This document has notes for refunds. Invalidate them first, then reissue it.',
      )
    }
    const sale = await saleOf(tx, orderId, null)
    const at = new Date()
    let issued: IssuedDocument
    try {
      issued = await adapter.issue(sale, account, {
        sequence: (key) => nextInSequence(tx, ctx.tenantId, locked, key),
        at,
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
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
        production: locked.production,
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
  await invalidateReplaced(ctx, row, replacement, input.note ?? null)
  return getFiscalDocument(ctx, newId)
}

// ── refunds ─────────────────────────────────────────────────────────────────
//
// `nextAttemptAt` on an ACCEPTED invoice means that its order's refunds have tax work to do: an
// invalidation (the sale is refunded in full) or a note for each partial refund. It stays set
// until that's done or a review item tells a person what to do, so nothing is lost when the
// authority is down.

/** How long until unfinished refund work is tried again. */
const REFUND_RETRY_MS = 10 * 60_000

/** Reasons of the review items about an invoice's refunds. */
const PARTIAL_REFUND = 'partial_refund'
const OTHER_ENVIRONMENT = 'other_environment'
const INVALIDATION_REJECTED = 'invalidation_rejected'
const INVALIDATION_FAILED = 'invalidation_failed'

const refundsDue = (adapter: FiscalAdapter, now: Date) => ({
  status: 'ACCEPTED' as const,
  kind: { in: Object.keys(adapter.kinds) },
  nextAttemptAt: { lte: now },
})

/** The refund a note was issued for, or a review item is about. */
const refundOf = (json: unknown) => {
  const id = (json as { refundId?: unknown } | null)?.refundId
  return typeof id === 'string' ? id : null
}

/**
 * The invoice an order's refunds belong to: the newest that's valid or on its way. While a
 * replacement is on its way they wait for it; a rejected one counts only when there's no other.
 */
async function currentInvoice(db: Db, adapter: FiscalAdapter, orderId: string) {
  const invoices = await db.fiscalDocument.findMany({
    where: {
      orderId,
      kind: { in: Object.keys(adapter.kinds) },
      status: { notIn: ['VOIDED', 'CLOSED'] },
    },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, production: true, nextAttemptAt: true },
  })
  return invoices.find((doc) => doc.status !== 'REJECTED') ?? invoices[0] ?? null
}

/**
 * Lock an order's documents, always in the same order. Take the account's lock first, and the
 * order's if the transaction changes it. What's read after this stays true until it ends.
 */
async function lockDocuments(tx: TenantTx, tenantId: string, orderId: string) {
  await tx.$queryRaw`SELECT id FROM tala.fiscal_document WHERE tenant_id = ${tenantId}::uuid AND order_id = ${orderId}::uuid ORDER BY id FOR UPDATE`
}

/** An answer about an invoice arrived: if the order was refunded meanwhile, its work is due. */
async function dueIfRefunded(tx: TenantTx, adapter: FiscalAdapter, orderId: string) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { refundedMinor: true },
  })
  if (!order || order.refundedMinor <= 0) return
  const invoice = await currentInvoice(tx, adapter, orderId)
  if (invoice?.status !== 'ACCEPTED') return
  await makeDue(tx, orderId, invoice)
}

/**
 * An invoice's refund work is due. Returns false when it can't start now: the sale is undone and
 * another worker holds the invoice. It can be asking the authority to invalidate it, and two
 * requests for one document are one too many, so the sweep looks again after that worker's lease.
 * (The changed value also tells that worker to leave it due.)
 */
async function makeDue(
  tx: TenantTx,
  orderId: string,
  invoice: Pick<DocumentRow, 'id' | 'nextAttemptAt'>,
) {
  const held = heldUntil(invoice.nextAttemptAt)
  const busy = held !== null && leftOfSale(await paidFor(tx, orderId)) <= 0
  await tx.fiscalDocument.update({
    where: { id: invoice.id },
    data: { nextAttemptAt: new Date(busy ? held + 1 : Date.now()) },
  })
  return !busy
}

/**
 * After a refund: record that the order's invoice has work to do, and return its id. Returns null
 * when there's nothing to do now: the invoice isn't accepted yet (`record` makes the work due when
 * it is), or it belongs to the account's other environment (see `inOtherEnvironment`).
 */
export async function markRefundsDue(ctx: FiscalContext, orderId: string): Promise<string | null> {
  const adapter = ctx.fiscal
  if (!adapter) return null
  return underAccount(ctx.db, ctx.tenantId, async (tx, account) => {
    await lockDocuments(tx, ctx.tenantId, orderId)
    const invoice = await currentInvoice(tx, adapter, orderId)
    if (invoice?.status !== 'ACCEPTED') return null
    if (account && !sameEnvironment(account, invoice)) {
      await inOtherEnvironment(tx, ctx.tenantId, invoice.id)
      return null
    }
    return (await makeDue(tx, orderId, invoice)) ? invoice.id : null
  })
}

/** An order's successful payments, with their successful refunds. */
const paidFor = (db: Db, orderId: string) =>
  db.payment.findMany({
    where: { orderId, status: 'SUCCESS' },
    select: {
      amountMinor: true,
      refunds: {
        where: { status: 'SUCCESS' },
        select: { id: true, amountMinor: true, updatedAt: true },
      },
    },
  })

/** What the business keeps of a sale; 0 when it's refunded in full. */
const leftOfSale = (payments: Awaited<ReturnType<typeof paidFor>>) =>
  payments.reduce((s, p) => s + p.amountMinor - p.refunds.reduce((r, x) => r + x.amountMinor, 0), 0)

/**
 * A refunded sale whose document isn't in the account's environment: nothing is sent. A test
 * document needs nothing more. A production document is still legally due an invalidation or a
 * credit note: a review item says so, and `resumeRefunds` makes the work due after the change back.
 */
async function inOtherEnvironment(db: Db, tenantId: string, id: string) {
  const doc = await db.fiscalDocument.findUniqueOrThrow({
    where: { id },
    select: { id: true, number: true, externalId: true, orderId: true, production: true },
  })
  if (!doc.production) return
  await reviewOnce(
    db,
    tenantId,
    id,
    {
      message: `Order refunded, but its production tax document ${doc.number ?? doc.externalId} didn't change: tax documents are in test. Switch them back to production, and Tala corrects the document with the next sweep.`,
      reason: OTHER_ENVIRONMENT,
      orderId: doc.orderId,
      documentId: id,
    },
    { perReason: true },
  )
}

/**
 * The account is in production: the refunds that happened while it was in test are due now. Their
 * open review items say which ones; they close when the work is done.
 */
async function resumeRefunds(tx: TenantTx) {
  const open = await tx.reviewItem.findMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      status: 'OPEN',
      details: { path: ['reason'], equals: OTHER_ENVIRONMENT },
    },
    select: { subjectId: true },
  })
  if (open.length === 0) return
  await tx.fiscalDocument.updateMany({
    where: {
      ...inEnvironment({ production: true }),
      id: { in: open.map((item) => item.subjectId) },
      status: 'ACCEPTED',
    },
    data: { nextAttemptAt: new Date() },
  })
}

/** Do an invoice's refund work if it's due, unless another worker is at it. */
export async function settleRefunds(ctx: FiscalContext, id: string): Promise<void> {
  const adapter = ctx.fiscal
  if (!adapter) return
  const lease = new Date(Date.now() + LEASE_MS)
  const { count } = await ctx.db.fiscalDocument.updateMany({
    where: { id, ...refundsDue(adapter, new Date()) },
    data: { nextAttemptAt: lease },
  })
  if (count === 0) return
  let done = false
  try {
    done = await refundWork(ctx, adapter, id, lease)
  } finally {
    // Only while the lease is still ours: a refund in the meantime made the work due again.
    await ctx.db.fiscalDocument.updateMany({
      where: { id, nextAttemptAt: lease },
      data: { nextAttemptAt: done ? null : new Date(Date.now() + REFUND_RETRY_MS) },
    })
  }
}

/** Do a business's due refund work. One invoice's failure doesn't stop the others. */
async function sweepRefunds(ctx: FiscalContext) {
  if (!ctx.fiscal) return
  const sending = await sendingAccount(ctx.db, ctx)
  if (!sending) return
  const due = await ctx.db.fiscalDocument.findMany({
    where: { ...inEnvironment(sending.account), ...refundsDue(ctx.fiscal, new Date()) },
    orderBy: { nextAttemptAt: 'asc' },
    take: 50,
    select: { id: true },
  })
  for (const { id } of due) {
    await settleRefunds(ctx, id).catch((error) =>
      console.error(`tala: the refund work of tax document ${id} failed`, error),
    )
  }
}

/** Returns whether the work is done; if not, it's tried again later. */
async function refundWork(ctx: FiscalContext, adapter: FiscalAdapter, id: string, lease: Date) {
  const doc = await ctx.db.fiscalDocument.findUniqueOrThrow({
    where: { id },
    select: DOCUMENT_SELECT,
  })
  const orderId = doc.orderId
  if (doc.status !== 'ACCEPTED' || !orderId) return true
  if ((await currentInvoice(ctx.db, adapter, orderId))?.id !== id) {
    const replacement = await acceptedReplacement(ctx.db, adapter, doc)
    // A replacement is on its way: the refunds belong to it once it's accepted.
    if (!replacement) return false
    // It was accepted, but the reissue didn't get to invalidate this one.
    try {
      return await invalidateOnce(ctx, adapter, doc, lease, {
        request: { reason: 'error', replacement, note: null },
        since: replacement.issuedAt,
        why: `Document replaced by ${replacement.number ?? replacement.externalId}`,
      })
    } catch (error) {
      if (error instanceof HttpError && error.code === 'invalid_state') return false
      throw error
    }
  }

  /** The account isn't in the document's environment (any more): the work waits for it. */
  const elsewhere = async () => {
    const sending = await sendingAccount(ctx.db, ctx)
    if (sending && sameEnvironment(sending.account, doc)) return false
    if (sending) await inOtherEnvironment(ctx.db, ctx.tenantId, id)
    return true
  }
  if (await elsewhere()) return false

  const since = await documentedAt(ctx.db, orderId)
  const payments = await paidFor(ctx.db, orderId)
  const refunds = payments
    .flatMap((p) => p.refunds)
    .filter((r) => !since || r.updatedAt >= since)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id))
  const last = refunds[refunds.length - 1]
  if (!last) return true
  try {
    const done =
      leftOfSale(payments) <= 0
        ? await invalidateOnce(ctx, adapter, doc, lease, {
            request: { reason: 'rescinded', replacement: null, note: 'Refunded' },
            since: last.updatedAt,
            why: 'Order refunded in full',
          })
        : await adjustForRefunds(ctx, doc, refunds)
    if (done) {
      await resolveReviews(ctx.db, id, ctx.actor, 'The refund was reported', OTHER_ENVIRONMENT)
    }
    return done
  } catch (error) {
    // The account or the document changed while this ran: look again later.
    if (error instanceof HttpError && error.code === 'invalid_state') {
      await elsewhere()
      return false
    }
    throw error
  }
}

/** A review item about an invoice's refunds: one for each reason and refund, even once closed. */
async function reviewRefund(
  db: Db,
  doc: DocumentRow,
  reason: string,
  text: string,
  refundId: string | null = null,
) {
  const items = await db.reviewItem.findMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId: doc.id,
      details: { path: ['reason'], equals: reason },
    },
    select: { details: true },
  })
  if (items.some((item) => refundOf(item.details) === refundId)) return
  await db.reviewItem.create({
    data: {
      id: uuidv7(),
      tenantId: doc.tenantId,
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId: doc.id,
      details: {
        message: text,
        reason,
        orderId: doc.orderId,
        documentId: doc.id,
        ...(refundId ? { refundId } : {}),
      },
    },
  })
}

/**
 * Invalidate an invoice without a person: its sale is refunded in full, or it was replaced. When
 * the authority refused the same request since then, it isn't asked again: a review item says so.
 */
async function invalidateOnce(
  ctx: FiscalContext,
  adapter: FiscalAdapter,
  doc: DocumentRow,
  lease: Date,
  {
    request,
    since,
    why,
  }: {
    request: InvalidateRequest
    since: Date
    /** Starts the review item, e.g. "Order refunded in full". */
    why: string
  },
) {
  const name = doc.number ?? doc.externalId
  const replacement = request.replacement
  /** Where an invalidation stands: waiting to be sent by hand, or refused since then. */
  const sent = async () => {
    const related = await ctx.db.fiscalDocument.findMany({
      where: { relatedId: doc.id, status: { in: ['MANUAL', 'REJECTED'] } },
      select: { id: true, kind: true, status: true, issuedAt: true, lastError: true, meta: true },
    })
    const events = related.filter((e) => !isSaleKind(adapter, e.kind))
    const named = (e: { meta: unknown }) =>
      (e.meta as { replacementId?: string } | null)?.replacementId ?? null
    return {
      waiting: events.some((e) => e.status === 'MANUAL'),
      refused: events.find(
        (e) =>
          e.status === 'REJECTED' && e.issuedAt >= since && named(e) === (replacement?.id ?? null),
      ),
    }
  }
  const refusal = async (event: { id: string; issuedAt: Date; lastError: string | null }) => {
    const now = await ctx.db.fiscalDocument.findUnique({
      where: { id: doc.id },
      select: { status: true },
    })
    // Invalidated by another worker in the meantime: that's why this one was refused.
    if (now?.status !== 'ACCEPTED') return
    // This refusal has its item already, even if it's closed: an unclear answer, or one recorded
    // by hand (by older releases, on the event).
    const reviewed = await ctx.db.reviewItem.count({
      where: {
        kind: 'FISCAL',
        subjectType: 'fiscal_document',
        OR: [
          { subjectId: event.id },
          {
            subjectId: doc.id,
            details: { path: ['reason'], equals: INVALIDATION_REJECTED },
            createdAt: { gte: event.issuedAt },
          },
        ],
      },
    })
    if (reviewed > 0) return
    await reviewInvalidation(
      ctx.db,
      doc,
      `${why}, but ${refusedText(doc, event.lastError ?? 'no reason given').replace(/^The/, 'the')}`,
    )
  }

  const before = await sent()
  if (before.waiting) return false
  if (before.refused) {
    await refusal(before.refused)
    return true
  }
  try {
    await invalidateRow(ctx, doc, request, { lease, automatic: true, why })
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    if (error.code === 'fiscal_unavailable') return false
    if (error.code !== 'fiscal_error') throw error
    const { refused } = await sent()
    if (refused) {
      await refusal(refused)
      return true
    }
    // It couldn't be built or sent (e.g. refused credentials): say so, and keep trying.
    await reviewRefund(
      ctx.db,
      doc,
      INVALIDATION_FAILED,
      `${why}, but ${name} couldn't be invalidated: ${error.message}`,
    )
    return false
  }
  // By hand: done once its result is recorded.
  return !(await sent()).waiting
}

/** Refunded in part: a credit note for each refund, where the document's kind takes one. */
async function adjustForRefunds(
  ctx: FiscalContext,
  doc: DocumentRow,
  refunds: { id: string; amountMinor: number; updatedAt: Date }[],
) {
  const items = await ctx.db.reviewItem.findMany({
    where: {
      kind: 'FISCAL',
      subjectType: 'fiscal_document',
      subjectId: doc.id,
      details: { path: ['reason'], equals: PARTIAL_REFUND },
    },
    select: { details: true, createdAt: true },
  })
  // Left to a person already. Items of older releases don't name a refund: they cover the ones
  // until then.
  const reviewed = (refund: { id: string; updatedAt: Date }) =>
    items.some((item) => {
      const id = refundOf(item.details)
      return id ? id === refund.id : item.createdAt >= refund.updatedAt
    })
  for (const refund of refunds) {
    if (reviewed(refund)) continue
    try {
      await adjustRow(
        ctx,
        doc,
        {
          direction: 'credit',
          amountMinor: refund.amountMinor,
          description: 'Devolución parcial',
        },
        refund.id,
      )
    } catch (error) {
      if (!(error instanceof HttpError) || error.code !== 'fiscal_error') throw error
      await reviewRefund(
        ctx.db,
        doc,
        PARTIAL_REFUND,
        `Order refunded in part: its tax document ${doc.number ?? doc.externalId} still shows the full sale.`,
        refund.id,
      )
    }
  }
  return true
}

/**
 * Issue a note adjusting an accepted document, then send it (or leave it to send by hand). With a
 * refund, only when it has no note yet; returns null when it has one.
 */
async function adjustRow(
  ctx: FiscalContext,
  row: DocumentRow,
  request: AdjustmentRequest,
  refundId: string | null = null,
) {
  const adapter = requireAdapter(ctx)
  await requireAccountFor(ctx, row)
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
  const orderId = row.orderId
  const id = uuidv7()
  const issuedOne = await ctx.db.$transaction(async (tx) => {
    const { row: locked, account } = await lockAccountFor(ctx, tx, row)
    // One note at a time for an order, so two workers never both make a refund's note.
    await lockDocuments(tx, ctx.tenantId, orderId)
    const original = await tx.fiscalDocument.findUnique({
      where: { id: row.id },
      select: { status: true },
    })
    if (original?.status !== 'ACCEPTED') {
      throw new HttpError(409, 'invalid_state', 'Only accepted sale documents can be adjusted')
    }
    if (refundId) {
      const notes = await tx.fiscalDocument.findMany({
        where: { relatedId: row.id },
        select: { meta: true },
      })
      if (notes.some((note) => refundOf(note.meta) === refundId)) return false
      // A replacement was issued in the meantime: the refund belongs to it once it's accepted.
      if ((await currentInvoice(tx, adapter, orderId))?.id !== row.id) {
        throw new HttpError(409, 'invalid_state', 'This document is being replaced')
      }
    }
    const sale = await saleOf(tx, orderId, row.taxProfileId)
    const at = new Date()
    let issued: IssuedDocument
    try {
      issued = await authorityFor(adapter, account).adjust(row, request, sale, {
        sequence: (key) => nextInSequence(tx, ctx.tenantId, locked, key),
        at,
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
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
        meta: {
          ...(issued.meta ?? {}),
          ...(refundId ? { refundId } : {}),
        } as Prisma.InputJsonValue,
        relatedId: row.id,
        taxProfileId: row.taxProfileId,
        production: locked.production,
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
    return true
  })
  if (!issuedOne) return null
  await transmitDocument(ctx.db, ctx, id)
  return id
}

/** A credit or debit note on an accepted document (a partial refund, a price correction). */
export async function adjustDocument(ctx: TenantContext, id: string, request: AdjustmentRequest) {
  const row = await loadDocument(ctx, id)
  const noteId = await adjustRow(ctx, row, request)
  return getFiscalDocument(ctx, noteId ?? id)
}

/** Run one of the adapter's exports over a month of accepted documents of the account's environment. */
export async function runExport(
  ctx: TenantContext,
  exportId: string,
  query: { month: string; storeId?: string | undefined },
) {
  const adapter = requireAdapter(ctx)
  if (!adapter.exports?.[exportId]) throw notFound('Export')
  const { account } = await requireAccount(ctx)
  const [year, month] = query.month.split('-').map(Number) as [number, number]
  // A month in the documents' own terms: the adapter filters precisely by issue date.
  const from = new Date(Date.UTC(year, month - 1, 1) - 86_400_000)
  const to = new Date(Date.UTC(year, month, 1) + 86_400_000)
  const rows = await ctx.db.fiscalDocument.findMany({
    where: {
      ...inEnvironment(account),
      issuedAt: { gte: from, lt: to },
      status: { in: ['ACCEPTED', 'VOIDED'] },
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(ctx.storeIds.length ? { storeId: { in: ctx.storeIds } } : {}),
    },
    orderBy: { issuedAt: 'asc' },
    select: DOCUMENT_SELECT,
  })
  return authorityFor(adapter, account).runExport(exportId, rows, query.month)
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
  const sending = await sendingAccount(ctx.db, ctx)
  if (!sending) throw notFound('Documents')
  const rows = await ctx.db.fiscalDocument.findMany({
    where: {
      ...inEnvironment(sending.account),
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
  const sending = await sendingAccount(ctx.db, ctx)
  if (sending) assertSameEnvironment(sending.account, row)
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
  const answer = storableAnswer({ ...t, signed: t.signed || row.signed } as Transmission)
  const original = await underAccount(ctx.db, ctx.tenantId, async (tx, now) => {
    if (now) assertSameEnvironment(now, row)
    const about = () =>
      row.relatedId
        ? tx.fiscalDocument.findUnique({ where: { id: row.relatedId }, select: DOCUMENT_SELECT })
        : null
    const orderId = (await about())?.orderId
    if (orderId) await lockDocuments(tx, ctx.tenantId, orderId)
    const related = await about()
    // An invalidation refused because the document is invalidated already: see recordInvalidation.
    const standsIn =
      answer.status === 'REJECTED' &&
      answer.alreadyInvalidated === 'this' &&
      related?.status === 'ACCEPTED' &&
      !isSaleKind(adapter, row.kind)
    const written = standsIn
      ? (
          await tx.fiscalDocument.updateMany({
            where: { id, status: row.status },
            data: {
              status: 'ACCEPTED',
              response: answer.response as Prisma.InputJsonValue,
              acceptedAt: new Date(),
              lastError: NO_STAMP,
            },
          })
        ).count > 0
      : await record(
          tx,
          adapter,
          ctx.tenantId,
          row,
          answer,
          related && !isSaleKind(adapter, row.kind) ? related : undefined,
        )
    if (!written) {
      throw new HttpError(
        409,
        'invalid_state',
        'The document changed in the meantime. Reload it and try again.',
      )
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'fiscal_document.recorded',
      subjectType: 'fiscal_document',
      subjectId: id,
      details: { status: standsIn ? 'ACCEPTED' : answer.status, number: row.number },
    })
    if (answer.status !== 'ACCEPTED' && !standsIn) return null
    await resolveReviews(tx, id, ctx.actor, 'Accepted (recorded by hand)')
    if (related && !isSaleKind(adapter, row.kind)) {
      // An event about a document (an invalidation): it's now invalidated.
      await originalInvalidated(tx, adapter, related, ctx.actor)
    } else if (related && related.status === 'ACCEPTED' && isInvoiceKind(adapter, row.kind)) {
      return related
    }
    return null
  })
  if (original) {
    // A replacement (reissue): now invalidate the original, naming it.
    const replacement = await ctx.db.fiscalDocument.findUniqueOrThrow({
      where: { id },
      select: DOCUMENT_SELECT,
    })
    await invalidateReplaced(ctx, original, replacement, null)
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
  const adapter = requireAdapter(ctx)
  await closeStragglers(ctx.db, adapter, ctx.tenantId, ctx.actor)
  const sending = await sendingAccount(ctx.db, ctx)
  if (!sending) return getFiscalAccount(ctx)
  const pending = await ctx.db.fiscalDocument.findMany({
    where: { ...inEnvironment(sending.account), status: 'PENDING' },
    orderBy: { issuedAt: 'asc' },
    take: 50,
    select: { id: true },
  })
  for (const { id } of pending) {
    await ctx.db.fiscalDocument.updateMany({
      where: { id, status: 'PENDING' },
      data: { nextAttemptAt: null },
    })
    await transmitDocument(ctx.db, ctx, id)
  }
  await resolveContingency(ctx.db, ctx, ctx.tenantId)
  // Refund work that waits to be tried again too, but not what another worker holds right now.
  await ctx.db.fiscalDocument.updateMany({
    where: {
      ...inEnvironment(sending.account),
      status: 'ACCEPTED',
      kind: { in: Object.keys(adapter.kinds) },
      nextAttemptAt: { gt: new Date(Date.now() + LEASE_MS) },
    },
    data: { nextAttemptAt: new Date() },
  })
  await sweepRefunds(ctx)
  return getFiscalAccount(ctx)
}

/** The files the adapter attaches to an emailed receipt for a document, once it's valid. */
export async function receiptAttachments(db: TenantDb, services: FiscalServices, id: string) {
  const adapter = services.fiscal
  if (!adapter?.attachments) return []
  const row = await db.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT })
  if (!row || (row.status !== 'ACCEPTED' && row.status !== 'CONTINGENCY')) return []
  const sending = await sendingAccount(db, services)
  // A document of the account's other environment: the email goes without files.
  if (!sending || !sameEnvironment(sending.account, row)) return []
  return authorityFor(adapter, sending.account).attachments(row)
}

export type { DocumentRow }
