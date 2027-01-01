import type { Prisma } from '@talajs/db'
import { HttpError } from '../errors.js'
import type {
  AdjustmentRequest,
  FiscalAccountContext,
  FiscalAdapter,
  FiscalAttachment,
  FiscalSale,
  InvalidationRequest,
  IssueContext,
  StoredDocument,
} from '../fiscal.js'
import { FiscalError } from '../fiscal.js'
import type { TenantTx } from '../types.js'

/**
 * Test and production tax documents never mix. A document belongs to the environment it was issued
 * in (`fiscal_document.production`), for good; an account is in one environment at a time. Tala
 * sends, changes, counts and exports a document only when the two are the same. This module holds
 * that rule: queries select with `inEnvironment`, and a stored document reaches the adapter only
 * through `authorityFor`.
 */

/** Anything that is in an environment: an account, or a document. */
export interface Environment {
  production: boolean
}

/** The `where` part for every query that selects documents to send, count or export. */
export const inEnvironment = (account: Environment) => ({ production: account.production })

export const sameEnvironment = (account: Environment, doc: Environment) =>
  account.production === doc.production

export function assertSameEnvironment(account: Environment, ...docs: Environment[]) {
  const other = docs.find((doc) => !sameEnvironment(account, doc))
  if (!other) return
  throw new HttpError(
    409,
    'invalid_state',
    other.production
      ? 'This is a production document. Switch tax documents back to production to send or change it.'
      : "This is a test document. It can't be sent or changed now that tax documents are in production.",
  )
}

// ── documents for the adapter ───────────────────────────────────────────────

/** A document's row, as far as the adapter needs it, with its environment. */
export type StoredRow = Omit<StoredDocument, 'meta'> & Environment & { meta: unknown }

/** A row as the adapter sees it. To send or change it, go through `authorityFor`. */
export const stored = (row: StoredRow): StoredDocument => ({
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

/**
 * The adapter with an account, for stored documents: the only way to give it one. Every call first
 * checks that the documents are in the account's environment, and throws a 409 if one isn't.
 */
export function authorityFor(adapter: FiscalAdapter, account: FiscalAccountContext) {
  const own = (...rows: StoredRow[]) => {
    assertSameEnvironment(account, ...rows)
    return rows.map(stored)
  }
  const one = (row: StoredRow) => {
    assertSameEnvironment(account, row)
    return stored(row)
  }
  const contingency = () => {
    if (!adapter.contingency) throw new FiscalError('This authority has no contingency')
    return adapter.contingency
  }
  return {
    async transmit(row: StoredRow) {
      return adapter.transmit(one(row), account)
    },
    async sign(row: StoredRow) {
      return adapter.sign(one(row), account)
    },
    async adjust(
      original: StoredRow,
      request: AdjustmentRequest,
      sale: FiscalSale,
      ctx: IssueContext,
    ) {
      const doc = one(original)
      if (!adapter.adjust) {
        throw new FiscalError("This authority's documents can't be adjusted with notes")
      }
      return adapter.adjust(doc, request, sale, account, ctx)
    },
    async invalidate(
      row: StoredRow,
      request: Omit<InvalidationRequest, 'replacement'> & {
        replacement: StoredRow | null
        send?: boolean
      },
    ) {
      const doc = one(row)
      const replacement = request.replacement ? one(request.replacement) : null
      return adapter.invalidate(doc, { ...request, replacement }, account)
    },
    async attachments(row: StoredRow) {
      const doc = one(row)
      return adapter.attachments ? adapter.attachments(doc, account) : []
    },
    async defer(row: StoredRow) {
      return contingency().defer(one(row), account)
    },
    async report(rows: StoredRow[], period: { from: Date; to: Date }) {
      return contingency().report(own(...rows), period, account)
    },
    async sendBatch(rows: StoredRow[]) {
      return contingency().send(own(...rows), account)
    },
    /** `rows`: the batch's documents, to check them. */
    async batchResults(batch: string, rows: StoredRow[]) {
      assertSameEnvironment(account, ...rows)
      return contingency().results(batch, account)
    },
    runExport(exportId: string, rows: StoredRow[], month: string) {
      const docs = own(...rows)
      const exporter = adapter.exports?.[exportId]
      if (!exporter) throw new FiscalError('This authority has no such export')
      return exporter.run(docs, month, account)
    },
  }
}

const noSecrets = () =>
  Promise.reject(new FiscalError("The customer's copy is made without the account's secrets"))

/**
 * The customer's copy of a stored document: for reading, in the document's own environment, also
 * when the account is in the other one. The adapter gets no secrets and no session, so a public
 * request can't sign or sign in. Nothing without a signature and a stamp.
 */
export async function customerCopy(
  adapter: FiscalAdapter,
  account: Pick<FiscalAccountContext, 'tenantId' | 'config'>,
  row: StoredRow,
): Promise<FiscalAttachment[]> {
  if (!adapter.attachments || !row.signed || !row.stamp) return []
  return adapter.attachments(stored(row), {
    tenantId: account.tenantId,
    config: account.config,
    production: row.production,
    secrets: noSecrets,
    session: { get: async () => null, set: noSecrets },
  })
}

// ── the account's lock ──────────────────────────────────────────────────────

export const ACCOUNT_SELECT = {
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

export type AccountRow = Prisma.FiscalAccountGetPayload<{ select: typeof ACCOUNT_SELECT }>

/**
 * Lock the business's account and return it as it is now. A transaction that creates or changes a
 * tax document takes `share` before any other fiscal row, so the environment it read stays true
 * until it commits; `PUT /fiscal` takes `update` and waits for those. Shared locks don't block each
 * other, so sales don't wait for sales.
 */
export async function lockAccount(
  tx: TenantTx,
  tenantId: string,
  mode: 'share' | 'update',
): Promise<AccountRow | null> {
  if (mode === 'update') {
    await tx.$queryRaw`SELECT id FROM tala.fiscal_account WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`
  } else {
    await tx.$queryRaw`SELECT id FROM tala.fiscal_account WHERE tenant_id = ${tenantId}::uuid FOR SHARE`
  }
  return tx.fiscalAccount.findFirst({ select: ACCOUNT_SELECT })
}

// ── numbers ─────────────────────────────────────────────────────────────────

/** No adapter makes a key that starts with this. */
const TEST_COUNTER = '@test/'

/**
 * The counter behind an adapter's sequence. Production keeps the adapter's own key, which was
 * shared by both environments before they were kept apart; test has its own.
 */
export const sequenceKey = (account: Environment, key: string) =>
  account.production ? key : `${TEST_COUNTER}${key}`

/**
 * Take the next number of a sequence, under the counter's lock. A new test counter continues from
 * the shared one, so that test numbers don't repeat either.
 */
export async function nextInSequence(
  tx: TenantTx,
  tenantId: string,
  account: Environment,
  key: string,
) {
  const own = sequenceKey(account, key)
  const [row] = await tx.$queryRaw<{ last: bigint }[]>`
    INSERT INTO tala.fiscal_sequence AS s (tenant_id, key, last)
    VALUES (${tenantId}::uuid, ${own}, 1 + COALESCE((
      SELECT shared.last FROM tala.fiscal_sequence shared
      WHERE shared.tenant_id = ${tenantId}::uuid AND shared.key = ${key} AND shared.key <> ${own}
    ), 0))
    ON CONFLICT (tenant_id, key) DO UPDATE SET last = s.last + 1
    RETURNING s.last`
  if (!row) throw new Error(`No number for the sequence ${own}`)
  return Number(row.last)
}

/**
 * An account changes from test to production: when no production document exists, the shared
 * counters hold only test numbers. Move them to the test counters, so production starts at 1.
 * When one exists, they hold production numbers: leave them alone, or a number would repeat.
 */
export async function startProductionNumbers(tx: TenantTx, tenantId: string) {
  const issued = await tx.fiscalDocument.findFirst({
    where: inEnvironment({ production: true }),
    select: { id: true },
  })
  if (issued) return
  await tx.$executeRaw`
    WITH moved AS (
      DELETE FROM tala.fiscal_sequence
      WHERE tenant_id = ${tenantId}::uuid AND NOT starts_with(key, ${TEST_COUNTER})
      RETURNING key, last
    )
    INSERT INTO tala.fiscal_sequence AS s (tenant_id, key, last)
    SELECT ${tenantId}::uuid, ${TEST_COUNTER} || moved.key, moved.last FROM moved
    ON CONFLICT (tenant_id, key) DO UPDATE SET last = GREATEST(s.last, excluded.last)`
}

// ── closing ─────────────────────────────────────────────────────────────────

/** Documents that still have to reach the authority. */
export const WAITING = ['PENDING', 'MANUAL', 'CONTINGENCY'] as const

/**
 * Close the business's waiting test documents: they're never sent, and stay in the history as they
 * are. Open review items of test documents are resolved too: nobody can act on them any more. Call
 * it under the account's lock, for an account that is (or is becoming) in production. Returns how
 * many were closed.
 */
export async function closeWaitingTests(tx: TenantTx, actor: string) {
  const { count } = await tx.fiscalDocument.updateMany({
    where: { ...inEnvironment({ production: false }), status: { in: [...WAITING] } },
    data: { status: 'CLOSED', nextAttemptAt: null },
  })
  const open = await tx.reviewItem.findMany({
    where: { kind: 'FISCAL', subjectType: 'fiscal_document', status: 'OPEN' },
    select: { id: true, subjectId: true },
  })
  if (open.length > 0) {
    const tests = await tx.fiscalDocument.findMany({
      where: {
        ...inEnvironment({ production: false }),
        id: { in: open.map((item) => item.subjectId) },
      },
      select: { id: true },
    })
    const ids = new Set(tests.map((doc) => doc.id))
    await tx.reviewItem.updateMany({
      where: {
        id: { in: open.filter((item) => ids.has(item.subjectId)).map((item) => item.id) },
        status: 'OPEN',
      },
      data: {
        status: 'RESOLVED',
        resolvedAt: new Date(),
        resolvedBy: actor,
        resolution: { note: 'A test document: tax documents are in production now' },
      },
    })
  }
  return count
}
