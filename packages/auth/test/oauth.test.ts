import { env } from 'cloudflare:workers'
import { createTalaApp, type EmailMessage, type Mailer } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { cleanupOAuthClients, createTalaAuth, resolveAccessToken } from '../src/index.js'

const ORIGIN = 'https://cafe.example'
const RESOURCE = `${ORIGIN}/tala/mcp`
const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const db = (e: Cloudflare.Env) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' })
const inbox: EmailMessage[] = []
const mailer: Mailer = {
  async send(m) {
    inbox.push(m)
    return { id: String(inbox.length) }
  },
}

const auth = createTalaAuth<Cloudflare.Env>({
  db,
  secret: 'test-secret-test-secret-test-secret-0123',
  baseURL: `${ORIGIN}/tala/auth`,
  mailer,
  oauth: { resource: RESOURCE, adminPath: '/admin' },
})
const app = new Hono<{ Bindings: Cloudflare.Env }>()
app.on(['GET', 'POST'], '/tala/auth/*', (c) => auth.handler(c.req.raw, c.env))
app.route(
  '/tala',
  createTalaApp<Cloudflare.Env>({
    db,
    auth: [auth.adapter, serviceToken({ token: SERVICE })],
    invitations: { acceptUrl: (t) => `${ORIGIN}/admin/invite/${t}`, mailer },
  }),
)

// Better Auth limits per /64, so vary the network part.
const ip = () => {
  const [a, b] = crypto.getRandomValues(new Uint16Array(2))
  return `2001:db8:${a?.toString(16)}:${b?.toString(16)}::1`
}
async function req(
  method: string,
  path: string,
  o: {
    body?: unknown
    form?: Record<string, string>
    cookie?: string
    bearer?: string
    origin?: string
  } = {},
) {
  const h = new Headers({ origin: o.origin ?? ORIGIN, 'cf-connecting-ip': ip() })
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
  const res = await app.request(
    `${ORIGIN}${path}`,
    { method, headers: h, body, redirect: 'manual' },
    env,
  )
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, location: res.headers.get('location'), headers: res.headers }
}
const cookieOf = (h: Headers) =>
  h
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .find((c) => c?.includes('session_token=')) ?? ''

/** A person who belongs to `count` businesses, signed in with a magic link. */
async function member(count = 1, role = 'MANAGER') {
  const email = `o-${uuidv7()}@example.com`
  const tenants: string[] = []
  let cookie = ''
  for (let i = 0; i < count; i++) {
    const t = await req('POST', '/tala/v1/tenants', {
      bearer: SERVICE,
      body: { name: `Café ${i}`, slug: `s-${uuidv7()}`, defaultCurrency: 'USD', ownerSubject: 'x' },
    })
    tenants.push(t.json.id)
    await req('POST', `/tala/v1/tenants/${t.json.id}/invitations`, {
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
    expect(
      (await req('POST', '/tala/v1/invitations/accept', { cookie, body: { token } })).status,
    ).toBe(200)
  }
  return { email, tenants, cookie }
}

async function pkce() {
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return { verifier, challenge }
}

async function register() {
  const reg = await req('POST', '/tala/auth/oauth2/register', {
    body: {
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: 'Claude',
    },
  })
  expect(reg.status).toBe(201)
  return reg.json.client_id as string
}

/** Run the authorize flow as a signed-in person; returns the token response. */
async function connect(
  person: { cookie: string; tenants: string[] },
  opts: { pick?: string; scope?: string } = {},
) {
  const clientId = await register()
  const { verifier, challenge } = await pkce()
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: opts.scope ?? 'tala:read tala:write offline_access',
    state: 'st',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: RESOURCE,
  })
  let at = await req('GET', `/tala/auth/oauth2/authorize?${q}`, { cookie: person.cookie })
  let next = new URL(at.location ?? '', ORIGIN)
  if (next.pathname === '/admin/oauth/business') {
    const list = await req('GET', '/tala/auth/tala/oauth-business', { cookie: person.cookie })
    expect(list.json.businesses).toHaveLength(person.tenants.length)
    const pick = await req('POST', '/tala/auth/tala/oauth-business', {
      cookie: person.cookie,
      body: { tenantId: opts.pick ?? person.tenants[0] },
    })
    expect(pick.status).toBe(200)
    at = await req('POST', '/tala/auth/oauth2/continue', {
      cookie: person.cookie,
      body: { postLogin: true, oauth_query: next.search.slice(1) },
    })
    next = new URL(at.json.url, ORIGIN)
  }
  expect(next.pathname).toBe('/admin/oauth/consent')
  const consent = await req('POST', '/tala/auth/oauth2/consent', {
    cookie: person.cookie,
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
  expect(token.status).toBe(200)
  return { ...token.json, clientId } as {
    access_token: string
    refresh_token: string
    clientId: string
  }
}

const resolve = async (token: string, resource = RESOURCE) => {
  const d = db(env)
  try {
    return await resolveAccessToken(d, token, resource)
  } finally {
    await d.dispose()
  }
}

describe('OAuth provider for MCP clients', () => {
  it('advertises itself and lets clients register without credentials', async () => {
    const meta = await req('GET', '/tala/auth/.well-known/oauth-authorization-server')
    expect(meta.json).toMatchObject({
      issuer: `${ORIGIN}/tala/auth`,
      registration_endpoint: `${ORIGIN}/tala/auth/oauth2/register`,
      code_challenge_methods_supported: ['S256'],
    })
    expect(meta.json.scopes_supported).toEqual(expect.arrayContaining(['tala:read', 'tala:write']))
    expect(await register()).toBeTruthy()
  })

  it('sends a signed-out person to the admin sign-in', async () => {
    const clientId = await register()
    const { challenge } = await pkce()
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      scope: 'tala:read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
    })
    const res = await req('GET', `/tala/auth/oauth2/authorize?${q}`)
    expect(new URL(res.location ?? '', ORIGIN).pathname).toBe('/admin/oauth/sign-in')
  })

  it('issues tokens bound to the one business, the resource and the scopes', async () => {
    const person = await member(1)
    const tokens = await connect(person)
    expect(tokens.access_token).toMatch(/^tala_at_/)
    const access = await resolve(tokens.access_token)
    expect(access).toMatchObject({
      tenantId: person.tenants[0],
      email: person.email,
      emailVerified: true,
      scopes: expect.arrayContaining(['tala:read', 'tala:write']),
    })
    expect(access?.subject).toMatch(/^ba:/)
    // A token is only good for the resource it was issued for.
    expect(await resolve(tokens.access_token, 'https://other.example/tala/mcp')).toBeNull()
    expect(await resolve('tala_at_forged')).toBeNull()
    expect(await resolve('not-a-tala-token')).toBeNull()
  })

  it('asks which business when there are several, and only accepts the person’s own', async () => {
    const person = await member(2)
    const stranger = await req('POST', '/tala/auth/tala/oauth-business', {
      cookie: person.cookie,
      body: { tenantId: uuidv7() },
    })
    expect(stranger.status).toBe(403)
    const crossSite = await req('POST', '/tala/auth/tala/oauth-business', {
      cookie: person.cookie,
      origin: 'https://evil.example',
      body: { tenantId: person.tenants[1] },
    })
    expect(crossSite.status).toBe(403)
    const tokens = await connect(person, { pick: person.tenants[1] })
    expect((await resolve(tokens.access_token))?.tenantId).toBe(person.tenants[1])
  })

  it('rotates refresh tokens, survives sign-out, and rejects a reused one', async () => {
    const person = await member(1)
    const tokens = await connect(person)
    const refresh = (token: string) =>
      req('POST', '/tala/auth/oauth2/token', {
        form: {
          grant_type: 'refresh_token',
          refresh_token: token,
          client_id: tokens.clientId,
          resource: RESOURCE,
        },
      })
    await req('POST', '/tala/auth/sign-out', { cookie: person.cookie, body: {} })
    const next = await refresh(tokens.refresh_token)
    expect(next.status).toBe(200)
    expect(next.json.refresh_token).not.toBe(tokens.refresh_token)
    expect((await resolve(next.json.access_token))?.tenantId).toBe(person.tenants[0])
    const reused = await refresh(tokens.refresh_token)
    expect([reused.status, reused.json.error]).toEqual([400, 'invalid_grant'])
  })

  it('cleans up clients that registered but were never used', async () => {
    const unused = await register()
    const person = await member(1)
    const used = await connect(person)
    const d = db(env)
    try {
      await d.client.authOAuthClient.updateMany({
        where: { clientId: { in: [unused, used.clientId] } },
        data: { createdAt: new Date(Date.now() - 2 * 86_400_000) },
      })
      await cleanupOAuthClients(d)
      const left = await d.client.authOAuthClient.findMany({
        where: { clientId: { in: [unused, used.clientId] } },
        select: { clientId: true },
      })
      expect(left.map((c) => c.clientId)).toEqual([used.clientId])
    } finally {
      await d.dispose()
    }
  })
})

describe('connected apps', () => {
  it('lists a person’s connections and disconnects one at once', async () => {
    const person = await member(1)
    const tokens = await connect(person)
    const list = await req('GET', '/tala/auth/tala/oauth-grants', { cookie: person.cookie })
    expect(list.json.grants).toMatchObject([
      {
        clientName: 'Claude',
        tenantId: person.tenants[0],
        tenantName: 'Café 0',
        scopes: ['tala:read', 'tala:write'],
      },
    ])
    const grantId = list.json.grants[0].id
    const other = await member(1)
    expect(
      (
        await req('POST', '/tala/auth/tala/oauth-grants', {
          cookie: other.cookie,
          body: { revoke: grantId },
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await req('POST', '/tala/auth/tala/oauth-grants', {
          cookie: person.cookie,
          origin: 'https://evil.example',
          body: { revoke: grantId },
        })
      ).status,
    ).toBe(403)
    expect(await resolve(tokens.access_token)).not.toBeNull()
    expect(
      (
        await req('POST', '/tala/auth/tala/oauth-grants', {
          cookie: person.cookie,
          body: { revoke: grantId },
        })
      ).status,
    ).toBe(200)
    expect(await resolve(tokens.access_token)).toBeNull()
    const refresh = await req('POST', '/tala/auth/oauth2/token', {
      form: {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: tokens.clientId,
        resource: RESOURCE,
      },
    })
    expect(refresh.json.error).toBe('invalid_grant')
    expect(
      (await req('GET', '/tala/auth/tala/oauth-grants', { cookie: person.cookie })).json.grants,
    ).toEqual([])
  })
})

describe("the owner's view of connected apps", () => {
  it('lists every connection to the business and disconnects any of them', async () => {
    const person = await member(1)
    const tenant = person.tenants[0] as string
    const tokens = await connect(person)
    const base = `/tala/v1/tenants/${tenant}`

    const list = await req('GET', `${base}/connections`, { bearer: SERVICE })
    expect(list.status).toBe(200)
    expect(list.json.data).toMatchObject([
      {
        person: { email: person.email },
        clientName: 'Claude',
        scopes: ['tala:read', 'tala:write'],
      },
    ])
    expect(list.json.data[0].lastUsedAt).toBeTruthy()
    // Owners only: the manager who connected it can't list everyone's.
    expect((await req('GET', `${base}/connections`, { cookie: person.cookie })).status).toBe(403)

    // Another business can't reach this connection.
    const other = await member(1)
    const otherBase = `/tala/v1/tenants/${other.tenants[0]}`
    expect(
      (await req('DELETE', `${otherBase}/connections/${list.json.data[0].id}`, { bearer: SERVICE }))
        .status,
    ).toBe(404)

    expect(
      (await req('DELETE', `${base}/connections/${list.json.data[0].id}`, { bearer: SERVICE }))
        .status,
    ).toBe(204)
    expect(await resolve(tokens.access_token)).toBeNull()
    expect((await req('GET', `${base}/connections`, { bearer: SERVICE })).json.data).toEqual([])
    // The person is still a member.
    expect((await req('GET', `${base}/items`, { cookie: person.cookie })).status).toBe(200)

    const log = await req('GET', `${base}/audit-log`, { bearer: SERVICE })
    const actions = log.json.data.map((e: { action: string }) => e.action)
    expect(actions.slice(0, 2)).toEqual(['connection.revoked', 'connection.created'])
    expect(log.json.data[1].details).toMatchObject({ clientName: 'Claude', email: person.email })
  })

  it('logs a person disconnecting their own app', async () => {
    const person = await member(1)
    await connect(person)
    const grants = await req('GET', '/tala/auth/tala/oauth-grants', { cookie: person.cookie })
    await req('POST', '/tala/auth/tala/oauth-grants', {
      cookie: person.cookie,
      body: { revoke: grants.json.grants[0].id },
    })
    const log = await req('GET', `/tala/v1/tenants/${person.tenants[0]}/audit-log`, {
      bearer: SERVICE,
    })
    expect(log.json.data[0]).toMatchObject({
      action: 'connection.revoked',
      actor: expect.stringMatching(/^ba:/),
    })
  })
})
