import { env } from 'cloudflare:workers'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createTalaApp, type EmailMessage, type Mailer } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { createTalaAuth } from '@talajs/auth'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { Hono } from 'hono'
import { createTalaMcp, talaWellKnown } from '../src/index.js'

export const ORIGIN = 'https://cafe.example'
export const RESOURCE = `${ORIGIN}/tala/mcp`
export const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
export const db = (e: Cloudflare.Env) =>
  createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' })
export const inbox: EmailMessage[] = []
const mailer: Mailer = {
  async send(m) {
    inbox.push(m)
    return { id: String(inbox.length) }
  },
}

export const auth = createTalaAuth<Cloudflare.Env>({
  db,
  secret: 'test-secret-test-secret-test-secret-0123',
  baseURL: `${ORIGIN}/tala/auth`,
  mailer,
  oauth: { resource: RESOURCE },
})

/** The example consumer: auth, API, MCP and discovery documents on one Worker. */
export function worker(
  mcpOptions: Partial<Parameters<typeof createTalaMcp<Cloudflare.Env>>[0]> = {},
) {
  const mcp = createTalaMcp<Cloudflare.Env>({ db, auth, ...mcpOptions })
  const app = new Hono<{ Bindings: Cloudflare.Env }>()
  app.get('/.well-known/*', (c) => talaWellKnown({ auth })(c.req.raw, c.env))
  app.on(['GET', 'POST'], '/tala/auth/*', (c) => auth.handler(c.req.raw, c.env))
  app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env))
  app.route(
    '/tala',
    createTalaApp<Cloudflare.Env>({
      db,
      auth: [auth.adapter, serviceToken({ token: SERVICE })],
      invitations: { acceptUrl: (t) => `${ORIGIN}/admin/invite/${t}`, mailer },
    }),
  )
  return app
}
export type Worker = ReturnType<typeof worker>
export const app = worker()

const ip = () => {
  const [a, b] = crypto.getRandomValues(new Uint16Array(2))
  return `2001:db8:${a?.toString(16)}:${b?.toString(16)}::1`
}

export async function req(
  method: string,
  path: string,
  o: {
    body?: unknown
    form?: Record<string, string>
    cookie?: string
    bearer?: string
    headers?: Record<string, string>
  } = {},
  target: Worker = app,
) {
  const h = new Headers({ origin: ORIGIN, 'cf-connecting-ip': ip(), ...o.headers })
  let body: string | undefined
  if (o.body !== undefined) {
    h.set('content-type', 'application/json')
    body = JSON.stringify(o.body)
  }
  if (o.form) {
    h.set('content-type', 'application/x-www-form-urlencoded')
    body = new URLSearchParams(o.form).toString()
  }
  if (o.cookie) h.set('cookie', o.cookie)
  if (o.bearer) h.set('authorization', `Bearer ${o.bearer}`)
  const res = await target.request(
    `${ORIGIN}${path}`,
    { method, headers: h, body, redirect: 'manual' },
    env,
  )
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, headers: res.headers }
}

const cookieOf = (h: Headers) =>
  h
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .find((c) => c?.includes('session_token=')) ?? ''

/** A business with a store, a menu and stock, owned by the operator. */
export async function business() {
  const t = await req('POST', '/tala/v1/tenants', {
    bearer: SERVICE,
    body: {
      name: 'Corner Café',
      slug: `c-${uuidv7()}`,
      defaultCurrency: 'USD',
      ownerSubject: 'operator',
    },
  })
  const base = `/tala/v1/tenants/${t.json.id}`
  const op = (method: string, path: string, body?: unknown) =>
    req(method, `${base}${path}`, { bearer: SERVICE, body })
  const store = (
    await op('POST', '/stores', {
      name: 'Main',
      slug: 'main',
      currency: 'USD',
      timezone: 'America/El_Salvador',
    })
  ).json
  const beans = (
    await op('POST', '/stock-levels', {
      storeId: store.id,
      name: 'Espresso beans (Bourbon)',
      onHand: 12,
      unit: 'kg',
    })
  ).json
  const oatMilk = (
    await op('POST', '/stock-levels', { storeId: store.id, name: 'Oat milk', onHand: 6 })
  ).json
  const milk = (
    await op('POST', '/modifier-groups', {
      name: 'Milk',
      minSelect: 0,
      maxSelect: 1,
      modifiers: [
        { name: 'Whole', priceDeltaMinor: 0 },
        { name: 'Oat', priceDeltaMinor: 75, stockLevelId: oatMilk.id },
        { name: 'Almond', priceDeltaMinor: 75 },
      ],
    })
  ).json
  const latte = (
    await op('POST', '/items', {
      name: 'Latte',
      variants: [{ name: '12oz', priceMinor: 450 }],
      modifierGroupIds: [milk.id],
    })
  ).json
  return { tenantId: t.json.id as string, base, op, store, beans, oatMilk, milk, latte }
}

/** A person with `role` in each of `tenantIds`, signed in with a magic link. */
export async function person(tenantIds: string[], role = 'MANAGER') {
  const email = `p-${uuidv7()}@example.com`
  let cookie = ''
  const memberships: string[] = []
  for (const tenantId of tenantIds) {
    await req('POST', `/tala/v1/tenants/${tenantId}/invitations`, {
      bearer: SERVICE,
      body: { email, role },
    })
    const token = /invite\/(\S+)/.exec(inbox.at(-1)?.text ?? '')?.[1] as string
    if (!cookie) {
      await req('POST', '/tala/auth/sign-in/magic-link', {
        body: { email, callbackURL: '/admin/' },
      })
      const link = new URL(
        /(https:\/\/cafe\.example\/\S+)/.exec(inbox.at(-1)?.text ?? '')?.[1] as string,
      )
      cookie = cookieOf((await req('GET', link.pathname + link.search)).headers)
    }
    const accepted = await req('POST', '/tala/v1/invitations/accept', { cookie, body: { token } })
    memberships.push(accepted.json.membership.id)
  }
  return { email, cookie, memberships }
}

/** Connect an OAuth client the way Claude does; returns the access token. */
export async function connect(
  who: { cookie: string },
  opts: { tenantId?: string; scope?: string } = {},
) {
  const reg = await req('POST', '/tala/auth/oauth2/register', {
    body: {
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: 'Claude',
    },
  })
  const clientId = reg.json.client_id as string
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const challenge = btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
    ),
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: opts.scope ?? 'tala:read tala:write offline_access',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: RESOURCE,
  })
  const at = await app.request(
    `${ORIGIN}/tala/auth/oauth2/authorize?${q}`,
    { headers: { cookie: who.cookie }, redirect: 'manual' },
    env,
  )
  let next = new URL(at.headers.get('location') ?? '', ORIGIN)
  if (next.pathname.endsWith('/oauth/business')) {
    await req('POST', '/tala/auth/tala/oauth-business', {
      cookie: who.cookie,
      body: { tenantId: opts.tenantId },
    })
    const cont = await req('POST', '/tala/auth/oauth2/continue', {
      cookie: who.cookie,
      body: { postLogin: true, oauth_query: next.search.slice(1) },
    })
    next = new URL(cont.json.url, ORIGIN)
  }
  const consent = await req('POST', '/tala/auth/oauth2/consent', {
    cookie: who.cookie,
    body: { accept: true, oauth_query: next.search.slice(1) },
  })
  const code = new URL(consent.json.url).searchParams.get('code') as string
  const token = await req('POST', '/tala/auth/oauth2/token', {
    form: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    },
  })
  return token.json.access_token as string
}

/** An MCP SDK client talking to the worker with a bearer token. */
export async function mcpClient(token: string, target: Worker = app) {
  const client = new Client({ name: 'test', version: '0' })
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('authorization', `Bearer ${token}`)
      return await target.request(String(input), { ...init, headers }, env)
    },
  })
  await client.connect(transport)
  return client
}

export const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const res = await client.callTool({ name, arguments: args })
  const text = (res.content as { text: string }[])[0]?.text ?? 'null'
  return { isError: res.isError === true, data: JSON.parse(text) }
}
