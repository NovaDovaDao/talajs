import { exports } from 'cloudflare:workers'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { uuidv7 } from '@talajs/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ORIGIN = 'https://pos.example.com'
const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

async function call(
  path: string,
  o: {
    body?: unknown
    form?: Record<string, string>
    bearer?: string
    cookie?: string
    method?: string
  } = {},
) {
  const headers = new Headers({ origin: ORIGIN, 'cf-connecting-ip': '198.51.100.9' })
  let body: string | undefined
  if (o.body !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(o.body)
  }
  if (o.form) {
    headers.set('content-type', 'application/x-www-form-urlencoded')
    body = new URLSearchParams(o.form).toString()
  }
  if (o.bearer) headers.set('authorization', `Bearer ${o.bearer}`)
  if (o.cookie) headers.set('cookie', o.cookie)
  const res = await exports.default.fetch(path.startsWith('http') ? path : `${ORIGIN}${path}`, {
    method: o.method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    ...(body === undefined ? {} : { body }),
    redirect: 'manual',
  })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, headers: res.headers }
}

afterEach(() => vi.restoreAllMocks())

describe('Claude-style connection through the example Worker', () => {
  it('discovers, registers, authorizes, and answers questions over MCP', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logged.push(args.join(' '))
    })
    const lastLink = (prefix: string) =>
      logged
        .flatMap((l) => l.match(new RegExp(`${prefix.replace(/[/.]/g, '\\$&')}\\S+`, 'g')) ?? [])
        .at(-1) as string

    // The operator provisions a business with stock, and invites its manager.
    const t = await call('/tala/v1/tenants', {
      bearer: SERVICE,
      body: {
        name: 'Example Café',
        slug: `e-${uuidv7()}`,
        defaultCurrency: 'USD',
        ownerSubject: 'ops@example.com',
      },
    })
    const base = `/tala/v1/tenants/${t.json.id}`
    const store = await call(`${base}/stores`, {
      bearer: SERVICE,
      body: { name: 'Main', slug: 'main', currency: 'USD' },
    })
    await call(`${base}/stock-levels`, {
      bearer: SERVICE,
      body: { storeId: store.json.id, name: 'Espresso beans', onHand: 7, unit: 'kg' },
    })
    const email = `m-${uuidv7()}@example.com`
    await call(`${base}/invitations`, { bearer: SERVICE, body: { email, role: 'MANAGER' } })
    const invite = lastLink(`${ORIGIN}/admin/invite/`).split('/').at(-1) as string

    // Claude: an unauthenticated call points at the metadata, which points at the server.
    const first = await call('/tala/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'initialize' } })
    expect(first.status).toBe(401)
    const prmUrl = /resource_metadata="([^"]+)"/.exec(
      first.headers.get('www-authenticate') ?? '',
    )?.[1] as string
    const prm = await call(prmUrl)
    expect(prm.json.resource).toBe(`${ORIGIN}/tala/mcp`)
    const issuer = new URL(prm.json.authorization_servers[0])
    const asm = await call(
      `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
    )
    const reg = await call(asm.json.registration_endpoint, {
      body: {
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        client_name: 'Claude',
      },
    })
    expect(reg.status).toBe(201)

    // The person: authorize → sign in with an emailed link → accept the invite → consent.
    const verifier = crypto.randomUUID() + crypto.randomUUID()
    const challenge = btoa(
      String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
        ),
      ),
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    const authorize = `${asm.json.authorization_endpoint}?${new URLSearchParams({
      response_type: 'code',
      client_id: reg.json.client_id,
      redirect_uri: CALLBACK,
      scope: 'tala:read tala:write offline_access',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: prm.json.resource,
    })}`
    const toSignIn = await call(authorize)
    expect(new URL(toSignIn.headers.get('location') ?? '', ORIGIN).pathname).toBe(
      '/admin/oauth/sign-in',
    )
    await call('/tala/auth/sign-in/magic-link', { body: { email, callbackURL: authorize } })
    const verify = new URL(lastLink(`${ORIGIN}/tala/auth/magic-link/verify`))
    const signedIn = await call(verify.pathname + verify.search)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token=')) as string
    expect(signedIn.headers.get('location')).toBe(authorize)
    expect(
      (await call('/tala/v1/invitations/accept', { cookie, body: { token: invite } })).status,
    ).toBe(200)
    const toConsent = await call(authorize, { cookie })
    const consentPage = new URL(toConsent.headers.get('location') ?? '', ORIGIN)
    expect(consentPage.pathname).toBe('/admin/oauth/consent')
    const consent = await call('/tala/auth/oauth2/consent', {
      cookie,
      body: { accept: true, oauth_query: consentPage.search.slice(1) },
    })
    const code = new URL(consent.json.url).searchParams.get('code') as string
    const token = await call(asm.json.token_endpoint, {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: CALLBACK,
        client_id: reg.json.client_id,
        code_verifier: verifier,
        resource: prm.json.resource,
      },
    })
    expect(token.json.access_token).toMatch(/^tala_at_/)

    // Claude, connected: "what's my espresso bean count?"
    const client = new Client({ name: 'claude-like', version: '0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/tala/mcp`), {
        fetch: async (input, init) => {
          const headers = new Headers(init?.headers)
          headers.set('authorization', `Bearer ${token.json.access_token}`)
          return await exports.default.fetch(String(input), { ...init, headers })
        },
      }),
    )
    const result = await client.callTool({
      name: 'list_stock_levels',
      arguments: { q: 'espresso' },
    })
    expect(
      JSON.parse((result.content as { text: string }[])[0]?.text ?? '{}').results,
    ).toMatchObject([{ name: 'Espresso beans', onHand: 7, unit: 'kg' }])

    // "Add almond milk to the milk options for 75 cents": proposed, confirmed, applied.
    const tool = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(
        ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]
          ?.text ?? '{}',
      )
    const group = await call(`${base}/modifier-groups`, {
      bearer: SERVICE,
      body: {
        name: 'Milk',
        minSelect: 0,
        maxSelect: 1,
        modifiers: [{ name: 'Whole', priceDeltaMinor: 0 }],
      },
    })
    const proposal = await tool('propose_modifier_group_change', {
      change: {
        operation: 'modifier.create',
        groupId: group.json.id,
        modifier: { name: 'Almond', priceDeltaMinor: 75 },
      },
    })
    expect(proposal).toMatchObject({ summary: 'Add option "Almond" to "Milk"', approval: 'chat' })
    expect((await tool('apply_proposal', { proposalId: proposal.proposalId })).status).toBe(
      'APPLIED',
    )
    const after = await call(`${base}/modifier-groups/${group.json.id}`, { bearer: SERVICE })
    expect(after.json.modifiers.map((m: { name: string }) => m.name).sort()).toEqual([
      'Almond',
      'Whole',
    ])
  })
})
