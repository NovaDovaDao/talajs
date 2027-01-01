import { env } from 'cloudflare:workers'
import type { Order } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { readTools } from '../src/tools/read.js'
import {
  business,
  call,
  connect,
  db,
  mcpClient,
  ORIGIN,
  person,
  RESOURCE,
  req,
  worker,
} from './helpers.js'

describe('discovery and authentication', () => {
  it('challenges unauthenticated calls and publishes the metadata Claude looks for', async () => {
    const res = await req('POST', '/tala/mcp', {
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    })
    expect(res.status).toBe(401)
    const challenge = res.headers.get('www-authenticate') ?? ''
    expect(challenge).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/tala/mcp"`,
    )
    expect(challenge).toContain('scope="tala:read tala:write"')

    for (const path of [
      '/.well-known/oauth-protected-resource/tala/mcp',
      '/.well-known/oauth-protected-resource',
    ]) {
      const prm = await req('GET', path)
      expect(prm.json).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [`${ORIGIN}/tala/auth`],
      })
    }
    const asm = await req('GET', '/.well-known/oauth-authorization-server/tala/auth')
    expect(asm.json).toMatchObject({
      issuer: `${ORIGIN}/tala/auth`,
      registration_endpoint: `${ORIGIN}/tala/auth/oauth2/register`,
    })
    expect((await req('GET', '/.well-known/security.txt')).status).toBe(404)

    const bad = await req('POST', '/tala/mcp', { bearer: 'tala_at_nope', body: {} })
    expect(bad.status).toBe(401)
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })

  it('accepts only POST, and refuses unknown browser origins', async () => {
    const b = await business()
    const token = await connect(await person([b.tenantId]))
    expect((await req('GET', '/tala/mcp', { bearer: token })).status).toBe(405)
    const evil = await req('POST', '/tala/mcp', {
      bearer: token,
      headers: { origin: 'https://evil.example', accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    })
    expect(evil.status).toBe(403)
  })
})

describe('tools', () => {
  it('answers questions about the business, as the person', async () => {
    const b = await business()
    const client = await mcpClient(await connect(await person([b.tenantId], 'STAFF')))
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'get_business_overview',
        'list_stock_levels',
        'sales_summary',
        'modifier_usage',
      ]),
    )
    for (const t of (await client.listTools()).tools) {
      const writes = /^(propose_|apply_|discard_)/.test(t.name)
      expect(t.annotations).toMatchObject({ readOnlyHint: !writes, title: t.title })
    }

    const overview = await call(client, 'get_business_overview')
    expect(overview.data).toMatchObject({
      business: { name: 'Corner Café' },
      yourRole: 'STAFF',
      stores: [{ name: 'Main', timezone: 'America/El_Salvador' }],
    })

    const stock = await call(client, 'list_stock_levels', { q: 'espresso' })
    expect(stock.data.results).toMatchObject([
      { name: 'Espresso beans (Bourbon)', onHand: 12, unit: 'kg' },
    ])
    const level = await call(client, 'get_stock_level', { id: b.beans.id })
    expect(level.data.note).toMatch(/no recipes yet/)

    const group = await call(client, 'get_modifier_group', { id: b.milk.id })
    expect(group.data).toMatchObject({ name: 'Milk', usedBy: [{ name: 'Latte' }] })
    expect(group.data.options.map((o: { name: string }) => o.name)).toEqual([
      'Whole',
      'Oat',
      'Almond',
    ])

    const item = await call(client, 'get_item', { id: b.latte.id })
    expect(item.data.variants[0].price).toEqual({ minor: 450, formatted: '$4.50' })
    expect(item.data.modifierGroups[0].name).toBe('Milk')

    // Sell two oat lattes, then ask how the milk options are used.
    const v = b.latte.variants[0].id
    const oat = b.milk.modifiers[1].id
    const order = await b.op('POST', '/orders', {
      storeId: b.store.id,
      lines: [{ variantId: v, quantity: 2, modifierIds: [oat] }],
    })
    await b.op('POST', `/orders/${order.json.id}/payments`, {
      method: 'CASH',
      amountMinor: order.json.totalMinor,
    })
    await b.op('POST', `/orders/${order.json.id}/complete`, {})
    const day = (await call(client, 'get_business_overview')).data.stores[0].today
    const usage = await call(client, 'modifier_usage', {
      from: day,
      to: day,
      modifierGroupId: b.milk.id,
    })
    expect(usage.data.items).toMatchObject([
      { itemName: 'Latte', unitsSold: 2, options: [{ name: 'Oat', count: 2, share: 1 }] },
    ])
    expect(usage.data.unusedOptions.map((o: { name: string }) => o.name).sort()).toEqual([
      'Almond',
      'Whole',
    ])
    const sales = await call(client, 'sales_summary', { from: day, to: day, groupBy: 'item' })
    expect(sales.data.totals).toMatchObject({ orders: 1, total: { minor: order.json.totalMinor } })
    expect(sales.data.rows[0]).toMatchObject({ label: 'Latte (12oz)', quantity: 2 })
    const orders = await call(client, 'list_orders', { status: 'COMPLETED' })
    expect(orders.data.results[0].completedAt).toMatch(/-06:00$/)

    // API errors come back as tool errors, without internals.
    const missing = await call(client, 'get_item', { id: '01900000-0000-7000-8000-000000000000' })
    expect(missing).toMatchObject({ isError: true, data: { error: 'not_found' } })
  })

  it('binds a connection to the one business it was made for', async () => {
    const a = await business()
    const other = await business()
    const who = await person([a.tenantId, other.tenantId])
    const client = await mcpClient(await connect(who, { tenantId: a.tenantId }))
    expect((await call(client, 'get_business_overview')).data.business.id).toBe(a.tenantId)
    // An id from the other business is simply not found.
    expect((await call(client, 'get_item', { id: other.latte.id })).data.error).toBe('not_found')
  })

  it('stops working on the next call when the person is removed', async () => {
    const b = await business()
    const who = await person([b.tenantId], 'STAFF')
    const token = await connect(who)
    const client = await mcpClient(token)
    expect((await call(client, 'list_items')).isError).toBe(false)
    await b.op('DELETE', `/memberships/${who.memberships[0]}`)
    const res = await req('POST', '/tala/mcp', {
      bearer: token,
      headers: { accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    })
    expect(res.status).toBe(401)
  })

  it('rate limits per connection', async () => {
    const b = await business()
    const token = await connect(await person([b.tenantId]))
    const limited = worker({ rateLimitPerGrant: 3 })
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) {
      const res = await req(
        'POST',
        '/tala/mcp',
        {
          bearer: token,
          headers: { accept: 'application/json, text/event-stream' },
          body: { jsonrpc: '2.0', id: i, method: 'ping' },
        },
        limited,
      )
      statuses.push(res.status)
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2)
  })
})

/** The link to a sale's tax document is the key to it: an assistant never gets it. */
it('V5 get_order and list_orders leave out the link to the tax document', async () => {
  const b = await business()
  const order = (
    await b.op('POST', '/orders', {
      storeId: b.store.id,
      lines: [{ name: 'Gift card', unitPriceMinor: 500 }],
    })
  ).json
  const token = '0123456789abcdef'.repeat(2)
  const client = db(env)
  await client.client.order.update({ where: { id: order.id }, data: { documentToken: token } })
  await client.dispose()

  const assistant = await mcpClient(await connect(await person([b.tenantId])))
  const one = await call(assistant, 'get_order', { id: order.id })
  expect(one.data.id).toBe(order.id)
  const list = await call(assistant, 'list_orders')
  expect(list.data.results).toHaveLength(1)
  expect(JSON.stringify([one, list])).not.toContain(token)

  // Also when the API's answer has the link, as it does where the business issues documents.
  const tool = readTools.find((t) => t.name === 'get_order')
  const answer = await tool?.run(
    {
      stores: [b.store],
      get: async () =>
        ({
          ...order,
          documentPage: { url: `https://pos.example.test/documents/${token}`, language: 'es' },
        }) satisfies Order,
    } as never,
    { id: order.id } as never,
  )
  expect(answer).toMatchObject({ id: order.id })
  expect(JSON.stringify(answer)).not.toContain(token)
})
