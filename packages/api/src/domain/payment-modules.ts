import type { PaymentModule } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import { forbidden, HttpError, notFound } from '../errors.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import type {
  ModuleState,
  PaymentAccountContext,
  PaymentAdapter,
  SetupResult,
} from '../payments.js'
import type { TenantContext } from '../types.js'
import { audit } from './audit.js'

type Row = { id: string; status: string; config: unknown; credentials: string | null }

export function adapterById(ctx: TenantContext, provider: string) {
  const adapter = ctx.payments.find((a) => a.id === provider)
  if (!adapter) throw notFound('Payment module')
  return adapter
}

async function rowFor(ctx: TenantContext, provider: string): Promise<Row | null> {
  return ctx.db.paymentAccount.findFirst({
    where: { provider },
    select: { id: true, status: true, config: true, credentials: true },
  })
}

function contextFor(ctx: TenantContext, row: Row | null): PaymentAccountContext {
  let cached: Promise<string | null> | undefined
  return {
    tenantId: ctx.tenantId,
    config: (row?.config ?? {}) as Record<string, unknown>,
    secret: () => {
      cached ??= row?.credentials
        ? decryptSecret(row.credentials, ctx.encryptionKey)
        : Promise.resolve(null)
      return cached
    },
  }
}

/** The business's account for an adapter (empty for adapters that need no setup). */
export async function accountFor(ctx: TenantContext, adapter: PaymentAdapter) {
  return contextFor(ctx, await rowFor(ctx, adapter.id))
}

/**
 * How long a module's "ready" answer is trusted before it's asked again. Any other answer is
 * asked again on the next request, so the module comes back as soon as the business fixes it
 * (funds the gas wallet, say).
 */
export const STATUS_TTL_MS = 60_000
/** A status check slower than this counts as failed (the last known state is used instead). */
const STATUS_TIMEOUT_MS = 3_000

/**
 * The last answer each module's `status` check gave, per tenant, in this isolate. A check that
 * throws or times out keeps the last answer, so one slow call to a provider (a public RPC, say)
 * doesn't close the shop. Only the module saying so ("not set up", "needs funds") does.
 */
const lastStatus = new Map<string, { at: number; state: ModuleState }>()

type StatusCheck = { state: ModuleState; stale: boolean } | { state: null; reason: string }

async function checkStatus(
  ctx: TenantContext,
  adapter: PaymentAdapter & { status: NonNullable<PaymentAdapter['status']> },
  row: Row | null,
  fresh: boolean,
): Promise<StatusCheck> {
  const key = `${ctx.tenantId}:${adapter.id}`
  const known = lastStatus.get(key)
  if (!fresh && known?.state.status === 'READY' && Date.now() - known.at < STATUS_TTL_MS) {
    return { state: known.state, stale: false }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const state = await Promise.race([
      adapter.status(contextFor(ctx, row)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${STATUS_TIMEOUT_MS / 1000}s`)),
          STATUS_TIMEOUT_MS,
        )
      }),
    ])
    lastStatus.set(key, { at: Date.now(), state })
    return { state, stale: false }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(
      `tala: payment module "${adapter.id}" status check failed for tenant ${ctx.tenantId}` +
        `${known ? ', using its last known state' : ''}: ${reason}`,
    )
    return known ? { state: known.state, stale: true } : { state: null, reason }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export interface ModuleCheck {
  /** Ask the module now rather than trust an answer from the last minute (paying does). */
  fresh?: boolean
  /**
   * When the check fails and there's no earlier answer: `false` (default) reports the module
   * unavailable; `true` assumes it's fine, so only a definite answer closes the shop's menu.
   */
  assumeReady?: boolean
}

/** Whether a module can take payments now, and what to tell the owner. */
export async function moduleOf(
  ctx: TenantContext,
  adapter: PaymentAdapter,
  check: ModuleCheck = {},
): Promise<PaymentModule> {
  const base = {
    provider: adapter.id,
    label: adapter.label ?? adapter.id,
    methods: [...adapter.methods],
    checkoutHint: adapter.checkoutHint ?? null,
    refundsAtProvider: !adapter.refund,
  }
  const row = adapter.setup ? await rowFor(ctx, adapter.id) : null
  if (adapter.setup && !row) {
    return {
      ...base,
      status: 'NOT_SET_UP',
      message: 'Not set up yet.',
      available: false,
      details: {},
    }
  }
  if (row?.status === 'DISCONNECTED') {
    return {
      ...base,
      status: 'DISABLED',
      message: 'Turned off.',
      available: false,
      details: (row.config ?? {}) as Record<string, unknown>,
    }
  }
  const { status } = adapter
  if (!status) {
    return { ...base, status: 'READY', message: null, available: true, details: {} }
  }
  const result = await checkStatus(ctx, { ...adapter, status }, row, check.fresh ?? false)
  if (!result.state) {
    return {
      ...base,
      status: check.assumeReady ? 'READY' : 'NOT_SET_UP',
      message: 'Could not check the module right now. Try again shortly.',
      available: check.assumeReady ?? false,
      details: {},
    }
  }
  const { state } = result
  return {
    ...base,
    status: state.status,
    message: state.message ?? null,
    available: state.status === 'READY',
    details: state.details ?? {},
  }
}

export async function listModules(ctx: TenantContext) {
  return Promise.all(ctx.payments.map((a) => moduleOf(ctx, a, { fresh: true })))
}

/** Connect or update a module: the adapter validates the settings; its secret is encrypted. */
export async function setupModule(
  ctx: TenantContext,
  provider: string,
  settings: Record<string, unknown>,
) {
  const adapter = adapterById(ctx, provider)
  if (!adapter.setup) throw new HttpError(400, 'validation_error', 'This module needs no setup')
  const row = await rowFor(ctx, provider)
  let result: SetupResult
  try {
    result = await adapter.setup(settings, row ? contextFor(ctx, row) : null)
  } catch (error) {
    throw new HttpError(400, 'validation_error', (error as Error).message)
  }
  const credentials = result.secret
    ? await encryptSecret(result.secret, ctx.encryptionKey)
    : (row?.credentials ?? null)
  await ctx.db.$transaction(async (tx) => {
    const data = {
      config: result.config as object,
      credentials,
      externalAccountId: result.externalAccountId,
      status: 'ACTIVE' as const,
    }
    if (row) await tx.paymentAccount.update({ where: { id: row.id }, data })
    else
      await tx.paymentAccount.create({
        data: { id: uuidv7(), tenantId: ctx.tenantId, provider, ...data },
      })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'payment_module.updated',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: { provider, config: result.config, newSecret: Boolean(result.secret) },
    })
  })
  return moduleOf(ctx, adapter, { fresh: true })
}

/** Turn a module off: no new payments. Its settings and secret stay, for refunds and withdrawals. */
export async function disableModule(ctx: TenantContext, provider: string) {
  const adapter = adapterById(ctx, provider)
  const row = await rowFor(ctx, provider)
  if (!row) throw notFound('Payment module')
  await ctx.db.$transaction(async (tx) => {
    await tx.paymentAccount.update({ where: { id: row.id }, data: { status: 'DISCONNECTED' } })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'payment_module.disabled',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: { provider },
    })
  })
  return moduleOf(ctx, adapter)
}

export async function runModuleAction(
  ctx: TenantContext,
  provider: string,
  action: string,
  input: Record<string, unknown>,
) {
  const adapter = adapterById(ctx, provider)
  const run = adapter.actions?.[action]
  if (!run) throw notFound('Action')
  const row = await rowFor(ctx, provider)
  if (adapter.setup && !row) throw forbidden('Set the module up first')
  let result: unknown
  try {
    result = await run(contextFor(ctx, row), input)
  } catch (error) {
    throw new HttpError(409, 'insufficient_funds', (error as Error).message)
  }
  await ctx.db.$transaction(async (tx) => {
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'payment_module.action',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: { provider, action, result: result as object },
    })
  })
  return { result, module: await moduleOf(ctx, adapter, { fresh: true }) }
}
