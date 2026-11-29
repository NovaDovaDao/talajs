import { oauthProvider } from '@better-auth/oauth-provider'
import { uuidv7 } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { APIError } from 'better-auth'

/** Scopes Tala's OAuth provider grants. `tala:write` implies read. */
export const OAUTH_SCOPES = ['tala:read', 'tala:write'] as const
export const ACCESS_TOKEN_PREFIX = 'tala_at_'
const REFRESH_TOKEN_PREFIX = 'tala_rt_'
const SUBJECT_PREFIX = 'ba:'

export interface OAuthProviderOptions {
  /**
   * The protected resource tokens are issued for: your MCP server's public URL, exactly, e.g.
   * `https://cafe.example/tala/mcp`. Tokens for any other resource are refused.
   */
  resource: string
  /** Where the admin is served, e.g. `/admin`. Sign-in, business choice and consent live there. */
  adminPath?: string
  /** Seconds. Default 900 (15 minutes). */
  accessTokenTtl?: number
  /** Seconds. Default 30 days. Rotated on every refresh. */
  refreshTokenTtl?: number
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Active memberships of a Better Auth user, in businesses that aren't disabled. */
export async function businessesOf(db: TalaDb, userId: string) {
  const rows = await db.client.membership.findMany({
    where: { subject: `${SUBJECT_PREFIX}${userId}`, revokedAt: null, tenant: { disabledAt: null } },
    select: { tenantId: true, role: true, tenant: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return rows.map((r) => ({ tenantId: r.tenantId, tenantName: r.tenant.name, role: r.role }))
}

/**
 * The business a connection is for: the only one, or the one chosen on the business screen
 * (stored on the sign-in session). Null when there's no valid choice yet.
 */
export async function chosenBusiness(db: TalaDb, userId: string, activeTenantId: unknown) {
  const businesses = await businessesOf(db, userId)
  if (businesses.length === 1) return businesses[0] ?? null
  return businesses.find((b) => b.tenantId === activeTenantId) ?? null
}

const model = (modelName: string) => ({ modelName })

/** The Better Auth plugin, configured for MCP clients such as Claude's custom connectors. */
export function talaOAuthProvider(db: TalaDb, options: OAuthProviderOptions) {
  const admin = (options.adminPath ?? '/admin').replace(/\/$/, '')
  const scopes = [...OAUTH_SCOPES, 'offline_access']
  return oauthProvider({
    loginPage: `${admin}/oauth/sign-in`,
    consentPage: `${admin}/oauth/consent`,
    // Opaque access tokens: looked up on every call, so revocation works on the next request.
    disableJwtPlugin: true,
    scopes: ['openid', ...scopes],
    // Claude registers itself (RFC 7591). Registered clients can do nothing until a person
    // signs in and consents; unused ones are removed by cleanupOAuthClients().
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultScopes: scopes,
    clientRegistrationAllowedScopes: scopes,
    resources: [{ identifier: options.resource, name: 'Tala', allowedScopes: scopes }],
    clientRegistrationDefaultResources: [options.resource],
    resourceSeedScope: 'process',
    accessTokenExpiresIn: options.accessTokenTtl ?? 900,
    refreshTokenExpiresIn: options.refreshTokenTtl ?? 30 * 86_400,
    storeTokens: { hash: (token) => sha256Hex(token) },
    prefix: { opaqueAccessToken: ACCESS_TOKEN_PREFIX, refreshToken: REFRESH_TOKEN_PREFIX },
    postLogin: {
      page: `${admin}/oauth/business`,
      // Ask whenever there's a choice to make, and only accept a valid one.
      shouldRedirect: async ({ user, session, isContinuation }) => {
        const businesses = await businessesOf(db, user.id)
        if (businesses.length === 1) return false
        const active = (session as { activeTenantId?: unknown }).activeTenantId
        return !(isContinuation && businesses.some((b) => b.tenantId === active))
      },
      consentReferenceId: async ({ user, session }) => {
        const active = (session as { activeTenantId?: unknown }).activeTenantId
        const business = await chosenBusiness(db, user.id, active)
        if (!business) {
          throw new APIError('FORBIDDEN', {
            error: 'access_denied',
            error_description: 'Choose a business you belong to',
          })
        }
        return business.tenantId
      },
    },
    schema: {
      oauthClient: model('authOAuthClient'),
      oauthResource: model('authOAuthResource'),
      oauthClientResource: model('authOAuthClientResource'),
      oauthRefreshToken: model('authOAuthRefreshToken'),
      oauthAccessToken: model('authOAuthAccessToken'),
      oauthConsent: model('authOAuthConsent'),
      oauthClientAssertion: model('authOAuthClientAssertion'),
    } as never,
    // Claude calls from Anthropic's servers, a small shared IP range, so per-IP limits are
    // shared by everyone connecting from Claude. The defaults (20 token and 5 registration
    // requests a minute) are too tight for that.
    rateLimit: { token: { window: 60, max: 120 }, register: { window: 60, max: 20 } },
    silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
  })
}

export interface OAuthAccess {
  /** `ba:<user id>`, the same subject as a cookie session. */
  subject: string
  userId: string
  email: string
  emailVerified: boolean
  name: string | null
  /** The business the grant is for. */
  tenantId: string
  scopes: string[]
  clientId: string
  clientName: string | null
}

/**
 * Resolve an access token for `resource`: unexpired, not revoked, issued for this resource, from
 * an enabled client, and bound to a business. Null otherwise. One indexed lookup.
 */
export async function resolveAccessToken(
  db: TalaDb,
  token: string,
  resource: string,
): Promise<OAuthAccess | null> {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null
  const row = await db.client.authOAuthAccessToken.findUnique({
    where: { token: await sha256Hex(token.slice(ACCESS_TOKEN_PREFIX.length)) },
    select: {
      expiresAt: true,
      revoked: true,
      resources: true,
      scopes: true,
      referenceId: true,
      clientId: true,
      client: { select: { disabled: true, name: true } },
      user: { select: { id: true, email: true, emailVerified: true, name: true } },
    },
  })
  if (!row?.user || !row.referenceId) return null
  if (!row.expiresAt || row.expiresAt <= new Date() || row.revoked) return null
  if (!row.resources.includes(resource) || row.client.disabled) return null
  return {
    subject: `${SUBJECT_PREFIX}${row.user.id}`,
    userId: row.user.id,
    email: row.user.email.toLowerCase(),
    emailVerified: row.user.emailVerified,
    name: row.user.name || null,
    tenantId: row.referenceId,
    scopes: row.scopes,
    clientId: row.clientId,
    clientName: row.client.name,
  }
}

/**
 * Remove clients that registered themselves but were never used: no consent and no tokens after
 * `olderThanHours` (default 24). Call it from a Cron Trigger.
 */
export async function cleanupOAuthClients(db: TalaDb, { olderThanHours = 24 } = {}) {
  const cutoff = new Date(Date.now() - olderThanHours * 3_600_000)
  const result = await db.client.authOAuthClient.deleteMany({
    where: {
      createdAt: { lt: cutoff },
      userId: null,
      consents: { none: {} },
      refreshTokens: { none: {} },
      accessTokens: { none: {} },
    },
  })
  // Expired access tokens are useless; keep the table small.
  await db.client.authOAuthAccessToken.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  return result.count
}

/** Record a connection change in the business's audit log (visible under Activity). */
async function auditConnection(
  db: TalaDb,
  userId: string,
  action: 'connection.created' | 'connection.revoked',
  consent: { id: string; clientId: string; referenceId: string | null; scopes: string[] },
) {
  if (!consent.referenceId) return
  const [user, client] = await Promise.all([
    db.client.authUser.findUnique({ where: { id: userId }, select: { email: true } }),
    db.client.authOAuthClient.findUnique({
      where: { clientId: consent.clientId },
      select: { name: true },
    }),
  ])
  await db.client.auditLog.create({
    data: {
      id: uuidv7(),
      tenantId: consent.referenceId,
      actor: `${SUBJECT_PREFIX}${userId}`,
      action,
      subjectType: 'connection',
      subjectId: consent.id,
      details: {
        clientName: client?.name ?? null,
        clientId: consent.clientId,
        email: user?.email ?? null,
        scopes: consent.scopes.filter((s) => s.startsWith('tala:')),
      },
    },
  })
}

/** After a person allows an app: log the connection in that business. */
export async function auditLatestConsent(db: TalaDb, userId: string) {
  const consent = await db.client.authOAuthConsent.findFirst({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, clientId: true, referenceId: true, scopes: true },
  })
  if (consent) await auditConnection(db, userId, 'connection.created', consent)
}

/** A person's connected apps: one per client and business they consented to. */
export async function listGrants(db: TalaDb, userId: string) {
  const consents = await db.client.authOAuthConsent.findMany({
    where: { userId },
    select: {
      id: true,
      clientId: true,
      referenceId: true,
      scopes: true,
      createdAt: true,
      client: { select: { name: true, uri: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
  const tenants = await db.client.tenant.findMany({
    where: { id: { in: consents.flatMap((c) => (c.referenceId ? [c.referenceId] : [])) } },
    select: { id: true, name: true },
  })
  const names = new Map(tenants.map((t) => [t.id, t.name]))
  const grants = []
  for (const c of consents) {
    const last = await db.client.authOAuthAccessToken.findFirst({
      where: { userId, clientId: c.clientId, referenceId: c.referenceId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    grants.push({
      id: c.id,
      clientName: c.client.name,
      clientUri: c.client.uri,
      tenantId: c.referenceId,
      tenantName: c.referenceId ? (names.get(c.referenceId) ?? null) : null,
      scopes: c.scopes.filter((s) => s.startsWith('tala:')),
      connectedAt: c.createdAt,
      lastUsedAt: last?.createdAt ?? null,
    })
  }
  return grants
}

/**
 * Disconnect: remove the consent and every token for that person, client and business, so the
 * app stops working on its next call and has to ask again.
 */
export async function revokeGrant(db: TalaDb, userId: string, consentId: string) {
  const consent = await db.client.authOAuthConsent.findFirst({
    where: { id: consentId, userId },
    select: { id: true, clientId: true, referenceId: true, scopes: true },
  })
  if (!consent) return false
  const where = { userId, clientId: consent.clientId, referenceId: consent.referenceId }
  await db.client.$transaction([
    db.client.authOAuthAccessToken.deleteMany({ where }),
    db.client.authOAuthRefreshToken.deleteMany({ where }),
    db.client.authOAuthConsent.deleteMany({ where }),
  ])
  await auditConnection(db, userId, 'connection.revoked', consent)
  return true
}
