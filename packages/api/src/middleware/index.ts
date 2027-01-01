import { Id, type MemberRole } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { createMiddleware } from 'hono/factory'
import { bearerToken } from '../auth/jwt.js'
import { forbidden, HttpError, notFound } from '../errors.js'
import type { FiscalAdapter } from '../fiscal.js'
import type { ImageOptions } from '../images.js'
import { sha256Hex, TERMINAL_TOKEN_PREFIX } from '../lib/secrets.js'
import type { PaymentAdapter } from '../payments.js'
import {
  type AuthAdapter,
  type Configurable,
  type Identity,
  resolveConfig,
  type TalaContext,
  type TalaEnv,
} from '../types.js'

/**
 * A database for the request, closed after the response (via waitUntil when available). It opens a
 * connection only when a query needs one, so a 401, a preflight or a 404 costs no database work.
 */
export function dbMiddleware<E>(createDb: (env: E) => TalaDb) {
  return createMiddleware<TalaEnv<E>>(async (c, next) => {
    const db = createDb(c.env)
    c.set('db', db)
    try {
      await db.run(next)
    } finally {
      const done = db.dispose()
      try {
        c.executionCtx.waitUntil(done)
      } catch {
        await done // no ExecutionContext (e.g. app.request in tests)
      }
    }
  })
}

/** How often a terminal's `lastSeenAt` is refreshed, at most. */
const LAST_SEEN_INTERVAL_MS = 60_000

/**
 * Paired-register tokens (`tala_t_…`) are checked first, against the stored hash; a revoked or
 * unknown token is a 401 rather than falling through to other adapters.
 */
async function authenticateTerminal(db: TalaDb, token: string): Promise<Identity> {
  const terminal = await db.client.terminal.findUnique({
    where: { tokenHash: await sha256Hex(token) },
    select: {
      id: true,
      tenantId: true,
      storeId: true,
      code: true,
      revokedAt: true,
      lastSeenAt: true,
    },
  })
  if (!terminal || terminal.revokedAt) {
    throw new HttpError(401, 'unauthenticated', 'Unknown or revoked terminal token')
  }
  const now = Date.now()
  if (!terminal.lastSeenAt || now - terminal.lastSeenAt.getTime() > LAST_SEEN_INTERVAL_MS) {
    await db.client.terminal.update({
      where: { id: terminal.id },
      data: { lastSeenAt: new Date(now) },
    })
  }
  const { revokedAt, lastSeenAt, ...identity } = terminal
  return { kind: 'terminal', subject: `terminal:${terminal.id}`, terminal: identity }
}

export const WRITE_SCOPE = 'tala:write'

/**
 * Limits on delegated identities, checked before any route runs: read-only scopes can't write,
 * and a tenant-bound identity can't write outside its tenant (creating tenants, accepting
 * invitations). Reads of other tenants fail later, in the tenant middleware.
 */
function assertDelegation(method: string, path: string, identity: Identity) {
  const write = method !== 'GET' && method !== 'HEAD'
  if (!write) return
  if (identity.scopes && !identity.scopes.includes(WRITE_SCOPE)) {
    throw new HttpError(403, 'forbidden', `This access is read-only (needs ${WRITE_SCOPE})`)
  }
  const own = `/v1/tenants/${identity.tenantId}`
  if (identity.tenantId && !path.endsWith(own) && !path.includes(`${own}/`)) {
    throw forbidden('This access is limited to one business')
  }
}

/** First adapter that recognises the request wins; no identity → 401. */
export function authenticate<E>(adapters: AuthAdapter<E>[]) {
  return createMiddleware<TalaEnv<E>>(async (c, next) => {
    const bearer = bearerToken(c.req.header('authorization'))
    if (bearer?.startsWith(TERMINAL_TOKEN_PREFIX)) {
      c.set('identity', await authenticateTerminal(c.get('db'), bearer))
      return next()
    }
    for (const adapter of adapters) {
      const identity = await adapter.authenticate(c)
      if (identity) {
        assertDelegation(c.req.method, c.req.path, identity)
        c.set('identity', identity)
        return next()
      }
    }
    throw new HttpError(401, 'unauthenticated', 'Authentication required')
  })
}

/**
 * Resolve `:tenantId` and the caller's membership. Non-members get 404 (not 403), so tenant
 * ids can't be probed. Downstream handlers only receive the tenant-scoped client.
 */
export interface PaymentServices<E> {
  payments?: Configurable<readonly PaymentAdapter[], E>
  encryptionKey?: Configurable<string, E>
  fiscal?: Configurable<FiscalAdapter, E>
}

/** The per-request payment services, for the tenant middleware and the public checkout. */
export function paymentServices<E>(options: PaymentServices<E>, env: E) {
  return {
    payments: options.payments ? resolveConfig(options.payments, env) : [],
    encryptionKey: options.encryptionKey ? resolveConfig(options.encryptionKey, env) : null,
    fiscal: options.fiscal ? resolveConfig(options.fiscal, env) : null,
    events: [] as string[],
  }
}

/** Where this API is mounted, worked out from a request to it: `https://host/tala`. */
function mountOf(requestUrl: string) {
  const url = new URL(requestUrl)
  return url.origin + url.pathname.slice(0, Math.max(0, url.pathname.indexOf('/v1/')))
}

/**
 * The image storage, and the public URL pictures are served under: `publicUrl` if set, otherwise
 * this API's own `/v1/public/images`, worked out from the request so any mount path works.
 */
export function imageServices<E>(images: ImageOptions<E> | undefined, env: E, requestUrl: string) {
  if (!images) return {}
  const base = images.publicUrl
    ? resolveConfig(images.publicUrl, env).replace(/\/+$/, '')
    : `${mountOf(requestUrl)}/v1/public/images`
  return { imageStorage: resolveConfig(images.storage, env), imageBase: base }
}

export interface CheckoutOptions<E> {
  /** A path on the API's host (default `/pay`) or a full URL. */
  url?: Configurable<string, E>
}

/** Where the checkout page is, as a full URL without a trailing slash. */
export function checkoutBase<E>(
  checkout: CheckoutOptions<E> | undefined,
  env: E,
  requestUrl: string,
) {
  const configured = checkout?.url ? resolveConfig(checkout.url, env) : '/pay'
  return new URL(configured, requestUrl).href.replace(/\/+$/, '')
}

export interface DocumentOptions<E> {
  /** A full URL, or a path on the API's host. Default: this API's own `/v1/public/documents`. */
  url?: Configurable<string, E>
}

/** Where customers download their tax documents, as a full URL without a trailing slash. */
export function documentBase<E>(
  documents: DocumentOptions<E> | undefined,
  env: E,
  requestUrl: string,
) {
  if (!documents?.url) return `${mountOf(requestUrl)}/v1/public/documents`
  return new URL(resolveConfig(documents.url, env), requestUrl).href.replace(/\/+$/, '')
}

export function tenantMiddleware<E>(
  options: PaymentServices<E> = {},
  images?: ImageOptions<E>,
  checkout?: CheckoutOptions<E>,
  documents?: DocumentOptions<E>,
) {
  return createMiddleware<TalaEnv<E>>(async (c, next) => {
    const services = {
      ...paymentServices(options, c.env),
      ...imageServices(images, c.env, c.req.url),
      checkoutBase: checkoutBase(checkout, c.env, c.req.url),
      documentBase: documentBase(documents, c.env, c.req.url),
    }
    const parsed = Id.safeParse(c.req.param('tenantId'))
    if (!parsed.success) throw notFound('Tenant')
    const tenantId = parsed.data
    const identity = c.get('identity')
    const db = c.get('db')
    if (identity.tenantId && identity.tenantId !== tenantId) throw notFound('Tenant')

    if (identity.terminal) {
      if (identity.terminal.tenantId !== tenantId) throw notFound('Tenant')
      const tenant = await db.client.tenant.findUnique({ where: { id: tenantId } })
      if (!tenant) throw notFound('Tenant')
      if (tenant.disabledAt) throw forbidden('Tenant is disabled')
      c.set('tenant', {
        tenantId,
        db: db.forTenant(tenantId),
        role: 'STAFF',
        storeIds: [identity.terminal.storeId],
        actor: identity.subject,
        membershipId: null,
        terminal: identity.terminal,
        ...services,
      })
      return next()
    }

    if (identity.kind === 'service') {
      const tenant = await db.client.tenant.findUnique({ where: { id: tenantId } })
      if (!tenant) throw notFound('Tenant')
      c.set('tenant', {
        tenantId,
        db: db.forTenant(tenantId),
        role: 'OWNER',
        storeIds: [],
        actor: identity.subject,
        membershipId: null,
        terminal: null,
        ...services,
      })
      return next()
    }

    const membership = await db.client.membership.findUnique({
      where: { tenantId_subject: { tenantId, subject: identity.subject } },
      include: { tenant: { select: { disabledAt: true } } },
    })
    if (!membership || membership.revokedAt) throw notFound('Tenant')
    if (membership.tenant.disabledAt) throw forbidden('Tenant is disabled')
    await refreshProfile(db, membership, identity)
    c.set('tenant', {
      tenantId,
      db: db.forTenant(tenantId),
      role: membership.role,
      storeIds: membership.storeIds,
      actor: identity.subject,
      membershipId: membership.id,
      terminal: null,
      ...services,
    })
    return next()
  })
}

/**
 * Keep a member's email and name in step with their identity source, so the team list and
 * registers show people rather than subjects. Writes only when something changed.
 */
async function refreshProfile(
  db: TalaDb,
  membership: { id: string; tenantId: string; email: string | null; displayName: string | null },
  identity: Identity,
) {
  const email = identity.emailVerified ? (identity.email ?? null) : membership.email
  // A person's own name wins; a manager-set name covers identity sources without one.
  const displayName = identity.name ?? membership.displayName
  if (email === membership.email && displayName === membership.displayName) return
  await db.client.$transaction(async (tx) => {
    await tx.membership.update({ where: { id: membership.id }, data: { email, displayName } })
  })
}

const RANK: Record<MemberRole, number> = { STAFF: 1, MANAGER: 2, OWNER: 3 }

export function hasRole(role: MemberRole, minimum: MemberRole): boolean {
  return RANK[role] >= RANK[minimum]
}

export function requireRole<E>(c: TalaContext<E>, minimum: MemberRole) {
  const { role } = c.get('tenant')
  if (!hasRole(role, minimum)) throw forbidden(`Requires role ${minimum} or higher`)
}

export function requireService<E>(c: TalaContext<E>) {
  if (c.get('identity').kind !== 'service') throw forbidden('Requires a service credential')
}

/** For `/sync`: only a paired register can push or pull. */
export function requireTerminal<E>(c: TalaContext<E>) {
  const terminal = c.get('tenant').terminal
  if (!terminal) throw forbidden('Requires a terminal token')
  return terminal
}
