import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js'
import {
  type AuthAdapter,
  type Configurable,
  consumeRateLimit,
  createTalaApp,
  type EventQueue,
  type Identity,
  type ImageOptions,
  type RateLimitRule,
} from '@talajs/api'
import { OAUTH_SCOPES, type OAuthAccess, resolveAccessToken, type TalaAuth } from '@talajs/auth'
import type { MemberRole } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { talaTools } from './tools/index.js'
import {
  type Query,
  type StoreInfo,
  type TalaTool,
  type ToolContext,
  ToolError,
  toolsFor,
} from './tools/types.js'
import { protectedResourceMetadataUrl } from './well-known.js'

export interface TalaMcpOptions<E> {
  /** The same per-request client factory as `createTalaApp`. */
  db: (env: E) => TalaDb
  /** The `createTalaAuth` instance, with `oauth` configured. */
  auth: TalaAuth<E>
  /** Domain events from writes, as for `createTalaApp`. */
  events?: { queue: Configurable<EventQueue, E> }
  /**
   * The same `images` as `createTalaApp`, so tools can link to item pictures. Links point at the
   * API mounted next to this server (`/tala/mcp` → `/tala`) unless `publicUrl` says otherwise.
   */
  images?: ImageOptions<E>
  /** Browser origins allowed to call the server (Claude calls from its servers and needs none). */
  allowedOrigins?: string[]
  /** Requests a minute per connection (person, client and business). Default 60. */
  rateLimitPerGrant?: number
  /** Requests a minute per business, across every connection. Default 300. */
  rateLimitPerBusiness?: number
  /** Replace or extend the tool list. */
  tools?: readonly TalaTool[]
}

const VERSION = '0.2.0'
/** Results larger than this are cut, and the model is told to page or narrow the query. */
const MAX_RESULT_CHARS = 50_000

interface Ctx {
  waitUntil(promise: Promise<unknown>): void
}

/** Per-request data for the internal API app, carried on a private env wrapper. */
const REQUEST = Symbol('tala-mcp-request')
type InternalEnv<E> = E & { [REQUEST]: { db: TalaDb; identity: Identity } }

function challenge(resource: string, status: 401 | 403, error?: string) {
  const parts = [
    `resource_metadata="${protectedResourceMetadataUrl(resource)}"`,
    `scope="${OAUTH_SCOPES.join(' ')}"`,
  ]
  if (error) parts.unshift(`error="${error}"`)
  return new Response(JSON.stringify({ error: error ?? 'unauthorized' }), {
    status,
    headers: {
      'content-type': 'application/json',
      'www-authenticate': `Bearer ${parts.join(', ')}`,
    },
  })
}

const jsonRpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

/**
 * A remote MCP server (Streamable HTTP, stateless) for Tala. Mount it at the URL you configured
 * as `oauth.resource` in `createTalaAuth`:
 *
 *     const mcp = createTalaMcp({ db, auth })
 *     app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env, c.executionCtx))
 */
export function createTalaMcp<E>(options: TalaMcpOptions<E>) {
  const tools = options.tools ?? talaTools
  // Internal requests go to http://tala.internal, so picture links need the public address.
  const imageOptions = options.images
  const resolve = <T>(value: Configurable<T, E>, env: E): T =>
    typeof value === 'function' ? (value as (env: E) => T)(env) : value
  const images: ImageOptions<InternalEnv<E>> | undefined = imageOptions && {
    storage: (env) => resolve(imageOptions.storage, env),
    publicUrl: (env) => {
      if (imageOptions.publicUrl) return resolve(imageOptions.publicUrl, env)
      const resource = options.auth.oauth(env)?.resource ?? ''
      return `${resource.replace(/\/mcp\/?$/, '')}/v1/public/images`
    },
  }

  // The REST API, called in-process as the person: the same validation, role and store checks
  // and response shapes as the admin, with nothing duplicated.
  const internalAuth: AuthAdapter<InternalEnv<E>> = {
    name: 'mcp',
    authenticate: async (c) => c.env[REQUEST].identity,
  }
  const api = createTalaApp<InternalEnv<E>>({
    // The request's own client; the MCP handler disposes of it once.
    db: (env) => ({ ...env[REQUEST].db, dispose: async () => {} }),
    auth: internalAuth,
    ...(options.events
      ? { events: options.events as { queue: Configurable<EventQueue, InternalEnv<E>> } }
      : {}),
    ...(images ? { images } : {}),
    openapi: false,
  })

  return async function handle(request: Request, env: E, ctx?: Ctx): Promise<Response> {
    const settings = options.auth.oauth(env)
    if (!settings) throw new Error('createTalaMcp: configure `oauth` in createTalaAuth')
    const resource = settings.resource

    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } })
    }
    // Browsers send Origin; reject unknown ones (DNS rebinding). Server-to-server calls have none.
    const origin = request.headers.get('origin')
    if (
      origin &&
      origin !== new URL(resource).origin &&
      !options.allowedOrigins?.includes(origin)
    ) {
      return jsonRpcError(403, 'Origin not allowed')
    }

    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!bearer) return challenge(resource, 401)

    const db = options.db(env)
    try {
      return await db.run(async () => {
        const access = await resolveAccessToken(db, bearer, resource)
        if (!access) return challenge(resource, 401, 'invalid_token')
        const membership = await db.client.membership.findUnique({
          where: { tenantId_subject: { tenantId: access.tenantId, subject: access.subject } },
          include: { tenant: { select: { name: true, defaultCurrency: true, disabledAt: true } } },
        })
        // Removed from the business (or the business disabled): the grant is worthless.
        if (!membership || membership.revokedAt || membership.tenant.disabledAt) {
          return challenge(resource, 401, 'invalid_token')
        }

        const grantLimit: RateLimitRule = { window: 60, max: options.rateLimitPerGrant ?? 60 }
        const businessLimit: RateLimitRule = {
          window: 60,
          max: options.rateLimitPerBusiness ?? 300,
        }
        for (const [key, rule] of [
          [`mcp:grant:${access.clientId}:${access.userId}:${access.tenantId}`, grantLimit],
          [`mcp:tenant:${access.tenantId}`, businessLimit],
        ] as const) {
          const limit = await consumeRateLimit(db, key, rule)
          if (!limit.allowed) {
            return jsonRpcError(429, 'Too many requests; slow down', {
              'retry-after': String(limit.retryAfter),
            })
          }
        }

        const identity: Identity = {
          kind: 'staff',
          subject: access.subject,
          email: access.email,
          emailVerified: access.emailVerified,
          ...(access.name ? { name: access.name } : {}),
          tenantId: access.tenantId,
          scopes: access.scopes,
          claims: { oauthClientId: access.clientId },
        }
        const internalEnv = Object.assign(Object.create(env as object), {
          [REQUEST]: { db, identity },
        }) as InternalEnv<E>
        const admin = `${new URL(resource).origin}${(settings.adminPath ?? '/admin').replace(/\/$/, '')}`
        const toolCtx = await toolContext(api, internalEnv, access, membership.role, {
          name: membership.tenant.name,
          currency: membership.tenant.defaultCurrency,
          proposalUrl: (id) => `${admin}/t/${access.tenantId}/proposals/${id}`,
        })

        const server = new McpServer(
          { name: 'tala', title: membership.tenant.name, version: VERSION },
          {
            jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
            instructions:
              'Tala runs this business: menu, stock, orders and sales. Call get_business_overview first for store ids and time zones. Money comes as exact minor units plus a formatted string; times are in the store time zone. Changes are two steps: a propose_* tool prepares one change and shows its diff; apply it with apply_proposal only after the person explicitly says yes to that change.',
          },
        )
        for (const tool of toolsFor(tools, membership.role, access.scopes))
          register(server, tool, toolCtx)

        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        await server.connect(transport)
        return await transport.handleRequest(request)
      })
    } finally {
      const done = db.dispose()
      if (ctx) ctx.waitUntil(done)
      else await done
    }
  }
}

function register(server: McpServer, tool: TalaTool, ctx: ToolContext) {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input.shape,
      annotations: {
        title: tool.title,
        readOnlyHint: tool.readOnly,
        destructiveHint: tool.destructive ?? false,
        openWorldHint: false,
      },
    },
    async (input: unknown) => {
      try {
        const result = await tool.run(ctx, tool.input.parse(input))
        let text = JSON.stringify(result)
        if (text.length > MAX_RESULT_CHARS) {
          text = JSON.stringify({
            error: 'result_too_large',
            message:
              'The result is too large. Narrow the query (q, dates, store) or use a smaller limit and page with nextCursor.',
          })
          return { content: [{ type: 'text' as const, text }], isError: true }
        }
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent: result as Record<string, unknown>,
        }
      } catch (error) {
        const e =
          error instanceof ToolError
            ? error
            : new ToolError('internal_error', 'Internal error', 500)
        if (!(error instanceof ToolError)) console.error('tala-mcp: tool failed', tool.name, error)
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify({ error: e.code, message: e.message }) },
          ],
          isError: true,
        }
      }
    },
  )
}

type InternalApp<E> = ReturnType<typeof createTalaApp<InternalEnv<E>>>

async function toolContext<E>(
  api: InternalApp<E>,
  env: InternalEnv<E>,
  access: OAuthAccess,
  role: MemberRole,
  tenant: { name: string; currency: string; proposalUrl: (id: string) => string },
): Promise<ToolContext> {
  const base = `/v1/tenants/${access.tenantId}`
  async function call<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const url = new URL(`http://tala.internal${base}${path}`)
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    }
    const res = await api.request(
      url.pathname + url.search,
      {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      },
      env,
    )
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (!res.ok) {
      throw new ToolError(
        json?.error?.code ?? 'error',
        json?.error?.message ?? res.statusText,
        res.status,
      )
    }
    return json as T
  }
  const stores = await call<{ data: StoreInfo[] }>('GET', '/stores', undefined, { limit: 200 })
  return {
    tenantId: access.tenantId,
    tenantName: tenant.name,
    currency: tenant.currency,
    role,
    scopes: access.scopes,
    stores: stores.data.map(({ id, name, currency, timezone }) => ({
      id,
      name,
      currency,
      timezone,
    })),
    get: (path, query) => call('GET', path, undefined, query),
    post: (path, body) => call('POST', path, body ?? {}),
    patch: (path, body) => call('PATCH', path, body),
    del: (path) => call('DELETE', path),
    proposalUrl: tenant.proposalUrl,
  }
}
