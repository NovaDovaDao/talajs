import type { MemberRole, TalaDb, TenantDb } from '@talajs/db'
import type { Context } from 'hono'
import type { FiscalAdapter } from './fiscal.js'
import type { ImageStorage } from './images.js'
import type { PaymentAdapter } from './payments.js'

/** Who is calling, as established by an auth adapter. */
export interface Identity {
  /**
   * `service` = platform operator: may provision tenants and act in any tenant as OWNER.
   * `terminal` = a paired register: STAFF in its own store, and the only caller of `/sync`.
   */
  kind: 'staff' | 'service' | 'terminal'
  /** Stable identifier: IdP `sub`, or the verified email for Cloudflare Access. */
  subject: string
  /** Verified token claims, for consumers' own hooks. */
  claims?: Record<string, unknown>
  /** Set when `kind` is `terminal`. */
  terminal?: TerminalIdentity
  /** Lower-cased email, when the identity source provides one. Invitations match on it. */
  email?: string
  /** Only a verified email can accept an invitation. */
  emailVerified?: boolean
  /** Display name, when the identity source provides one. */
  name?: string
  /**
   * Delegated access (e.g. an OAuth token for an MCP client) is bound to one tenant: other
   * tenants answer 404, and routes outside a tenant refuse writes.
   */
  tenantId?: string
  /**
   * Delegated scopes. Without `tala:write`, only reads (GET) are allowed. The caller's role still
   * applies on top: scopes narrow what a person can do, never widen it.
   */
  scopes?: readonly string[]
}

export interface TerminalIdentity {
  id: string
  tenantId: string
  storeId: string
  code: string
}

/** The tenant a request acts in, resolved once by the tenant middleware. */
export interface TenantContext {
  tenantId: string
  /** Tenant-scoped client; the only database handle domain code receives. */
  db: TenantDb
  role: MemberRole
  /** Stores the caller may act in; empty = all stores. */
  storeIds: string[]
  /** Recorded on ledgers and notes. */
  actor: string
  /** The caller's membership, for staff identities. */
  membershipId: string | null
  /** The paired register making the request, if any. */
  terminal: TerminalIdentity | null
  /** Payment adapters configured for this request (cash needs none). */
  payments: readonly PaymentAdapter[]
  /** For payment module secrets (see `encryptionKey` in createTalaApp). */
  encryptionKey: string | null
  /** The deployment's tax-document adapter, if any (see `fiscal` in createTalaApp). */
  fiscal: FiscalAdapter | null
  /** Ids of domain events written during this request, queued once it succeeds. */
  events: string[]
  /** Where item pictures are kept (see `images` in createTalaApp); absent when not set up. */
  imageStorage?: ImageStorage | undefined
  /** The public URL item pictures are served under, without a trailing slash. */
  imageBase?: string | undefined
  /** Where the customer's checkout page is served, without a trailing slash. */
  checkoutBase?: string | undefined
  /** Where customers download their tax documents, without a trailing slash. */
  documentBase?: string | undefined
}

export interface TalaVariables {
  db: TalaDb
  identity: Identity
  tenant: TenantContext
}

export interface TalaEnv<E = unknown> {
  // Hono requires an object type here.
  Bindings: E & object
  Variables: TalaVariables
}

export type TalaContext<E = unknown> = Context<TalaEnv<E>>

/** A value given directly, or read from the Worker env per request. */
export type Configurable<T, E> = T | ((env: E) => T)

export function resolveConfig<T, E>(value: Configurable<T, E>, env: E): T {
  return typeof value === 'function' ? (value as (env: E) => T)(env) : value
}

export interface AuthAdapter<E = unknown> {
  readonly name: string
  /** Return an identity, or null if this adapter doesn't recognise the request. */
  authenticate(c: TalaContext<E>): Promise<Identity | null>
}

/** Tenant-scoped interactive transaction client. */
export type TenantTx = Parameters<Parameters<TenantDb['$transaction']>[0]>[0]
