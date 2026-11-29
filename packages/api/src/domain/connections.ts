import { notFound } from '../errors.js'
import type { TenantContext } from '../types.js'
import { audit } from './audit.js'

/**
 * Apps people have connected to this business (OAuth grants from `@talajs/auth`, for MCP clients
 * such as Claude). The grant tables live in `tala_auth`, outside tenant scoping, so every query
 * here filters on the grant's business (`reference_id`) explicitly.
 */
export async function listConnections(ctx: TenantContext) {
  const db = ctx.db as unknown as RawClient
  const consents = await db.$queryRaw<ConsentRow[]>`
    SELECT c.id::text AS id, c.client_id AS "clientId", c.user_id::text AS "userId",
           c.scopes, c.created_at AS "connectedAt",
           cl.name AS "clientName", u.email, u.name,
           (SELECT max(t.created_at) FROM tala_auth.oauth_access_token t
             WHERE t.user_id = c.user_id AND t.client_id = c.client_id
               AND t.reference_id = c.reference_id) AS "lastUsedAt"
    FROM tala_auth.oauth_consent c
    JOIN tala_auth.oauth_client cl ON cl.client_id = c.client_id
    JOIN tala_auth."user" u ON u.id = c.user_id
    WHERE c.reference_id = ${ctx.tenantId}
    ORDER BY c.created_at DESC`
  return consents.map((c) => ({
    id: c.id,
    person: { email: c.email, name: c.name || null },
    clientName: c.clientName,
    clientId: c.clientId,
    scopes: c.scopes.filter((s) => s.startsWith('tala:')),
    connectedAt: c.connectedAt,
    lastUsedAt: c.lastUsedAt,
  }))
}

/** Disconnect someone's app from this business: the grant and every token for it, at once. */
export async function revokeConnection(ctx: TenantContext, id: string) {
  const db = ctx.db as unknown as RawClient
  const [consent] = await db.$queryRaw<ConsentRow[]>`
    SELECT c.id::text AS id, c.client_id AS "clientId", c.user_id::text AS "userId", c.scopes,
           cl.name AS "clientName", u.email, u.name
    FROM tala_auth.oauth_consent c
    JOIN tala_auth.oauth_client cl ON cl.client_id = c.client_id
    JOIN tala_auth."user" u ON u.id = c.user_id
    WHERE c.id = ${id}::uuid AND c.reference_id = ${ctx.tenantId}`
  if (!consent) throw notFound('Connection')
  await ctx.db.$transaction(async (tx) => {
    const raw = tx as unknown as RawClient
    const grant = [consent.userId, consent.clientId, ctx.tenantId] as const
    await raw.$executeRaw`DELETE FROM tala_auth.oauth_access_token
      WHERE user_id = ${grant[0]}::uuid AND client_id = ${grant[1]} AND reference_id = ${grant[2]}`
    await raw.$executeRaw`DELETE FROM tala_auth.oauth_refresh_token
      WHERE user_id = ${grant[0]}::uuid AND client_id = ${grant[1]} AND reference_id = ${grant[2]}`
    await raw.$executeRaw`DELETE FROM tala_auth.oauth_consent
      WHERE user_id = ${grant[0]}::uuid AND client_id = ${grant[1]} AND reference_id = ${grant[2]}`
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'connection.revoked',
      subjectType: 'connection',
      subjectId: consent.id,
      details: { clientName: consent.clientName, clientId: consent.clientId, email: consent.email },
    })
  })
}

interface ConsentRow {
  id: string
  clientId: string
  userId: string
  scopes: string[]
  connectedAt: Date
  clientName: string | null
  email: string
  name: string | null
  lastUsedAt: Date | null
}

interface RawClient {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>
}
