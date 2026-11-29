import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createTalaApp } from '../src/index.js'
import { cafe } from './fixtures.js'
import { testDb } from './helpers.js'

const db = testDb(env)

async function setup() {
  const ctx = await cafe()
  const manager = await ctx.t.member('MANAGER')
  const staff = await ctx.t.member('STAFF')
  return { ...ctx, manager, staff, m: ctx.t.as(manager.caller), s: ctx.t.as(staff.caller) }
}

const renameLatte = (itemId: string, name = 'Café latte') => ({
  change: { operation: 'item.update', itemId, fields: { name } },
})

describe('proposals', () => {
  it('proposes with a diff, applies once, and records it all', async () => {
    const { m, latte, t } = await setup()
    const p = await m.post('/proposals', renameLatte(latte.id))
    expect(p.status, JSON.stringify(p.body)).toBe(201)
    expect(p.body).toMatchObject({
      status: 'PENDING',
      summary: 'Change menu item "Latte": name',
      diff: [{ field: 'name', before: 'Latte', after: 'Café latte' }],
      approvalRequired: false,
      role: 'MANAGER',
    })
    expect((await m.get(`/items/${latte.id}`)).body.name).toBe('Latte') // not applied yet

    const applied = await m.post(`/proposals/${p.body.id}/apply`)
    expect(applied.body).toMatchObject({ status: 'APPLIED', result: { name: 'Café latte' } })
    expect((await m.get(`/items/${latte.id}`)).body.name).toBe('Café latte')
    const again = await m.post(`/proposals/${p.body.id}/apply`)
    expect([again.status, again.body.status, again.body.appliedAt]).toEqual([
      200,
      'APPLIED',
      applied.body.appliedAt,
    ])

    const audit = await t.as(t.owner.caller).get(`/audit-log?subjectId=${p.body.id}`)
    expect(audit.body.data.map((e: { action: string }) => e.action)).toEqual([
      'proposal.applied',
      'proposal.created',
    ])
  })

  it('needs the role the change needs, now and when applying', async () => {
    const { s, m, latte, croissants, t, manager } = await setup()
    expect((await s.post('/proposals', renameLatte(latte.id))).status).toBe(403)
    const stock = await s.post('/proposals', {
      change: {
        operation: 'stock.adjust',
        stockLevelId: croissants.id,
        adjustment: { reason: 'RECEIVE', delta: 6 },
      },
    })
    expect(stock.body).toMatchObject({
      summary: 'Receive "Croissants" by +6',
      diff: [{ field: 'onHand', before: 5, after: 11 }],
    })
    expect((await s.post(`/proposals/${stock.body.id}/apply`)).body.status).toBe('APPLIED')

    const p = await m.post('/proposals', renameLatte(latte.id))
    await t.as(t.owner.caller).patch(`/memberships/${manager.membershipId}`, { role: 'STAFF' })
    expect((await m.post(`/proposals/${p.body.id}/apply`)).status).toBe(403)
  })

  it('only the proposer can see or apply it', async () => {
    const { m, t, latte } = await setup()
    const p = await m.post('/proposals', renameLatte(latte.id))
    const owner = t.as(t.owner.caller)
    expect((await owner.get(`/proposals/${p.body.id}`)).status).toBe(404)
    expect((await owner.post(`/proposals/${p.body.id}/apply`)).status).toBe(404)
    expect((await owner.get('/proposals')).body.data).toEqual([])
    expect(
      (await m.get('/proposals?status=PENDING')).body.data.map((x: { id: string }) => x.id),
    ).toEqual([p.body.id])
  })

  it('refuses expired, discarded or stale proposals', async () => {
    const { m, latte, ids } = await setup()
    const expired = await m.post('/proposals', renameLatte(latte.id))
    await db.client.proposal.update({
      where: { id: expired.body.id },
      data: { expiresAt: new Date(Date.now() - 1) },
    })
    expect((await m.get(`/proposals/${expired.body.id}`)).body.status).toBe('EXPIRED')
    const late = await m.post(`/proposals/${expired.body.id}/apply`)
    expect([late.status, late.body.error.code]).toEqual([409, 'invalid_state'])

    const discarded = await m.post('/proposals', renameLatte(latte.id))
    expect((await m.post(`/proposals/${discarded.body.id}/discard`)).body.status).toBe('DISCARDED')
    expect((await m.post(`/proposals/${discarded.body.id}/apply`)).status).toBe(409)

    // Someone changes the latte's price after the proposal: it must not apply.
    const stale = await m.post('/proposals', renameLatte(latte.id))
    await m.patch(`/items/${latte.id}/variants/${ids.latte12}`, { priceMinor: 475 })
    const res = await m.post(`/proposals/${stale.body.id}/apply`)
    expect([res.status, res.body.error.code]).toEqual([409, 'target_changed'])
    expect((await m.get(`/items/${latte.id}`)).body.name).toBe('Latte')
  })

  it('a received delivery applies whatever the count; a recount needs the count it saw', async () => {
    const { s, croissants } = await setup()
    const received = await s.post('/proposals', {
      change: {
        operation: 'stock.adjust',
        stockLevelId: croissants.id,
        adjustment: { reason: 'RECEIVE', delta: 2 },
      },
    })
    const recount = await s.post('/proposals', {
      change: {
        operation: 'stock.adjust',
        stockLevelId: croissants.id,
        adjustment: { reason: 'RECOUNT', count: 9 },
      },
    })
    await s.post(`/stock-levels/${croissants.id}/adjustments`, {
      reason: 'ADJUST',
      delta: -1,
      note: 'dropped',
    })
    expect((await s.post(`/proposals/${received.body.id}/apply`)).body.status).toBe('APPLIED')
    expect((await s.post(`/proposals/${recount.body.id}/apply`)).body.error.code).toBe(
      'target_changed',
    )
  })

  it('adds and changes modifier options, and variants', async () => {
    const { m, ids, latte } = await setup()
    const group = (await m.get(`/items/${latte.id}`)).body.modifierGroupIds[0]
    const add = await m.post('/proposals', {
      change: {
        operation: 'modifier.create',
        groupId: group,
        modifier: { name: 'Almond', priceDeltaMinor: 75 },
      },
    })
    expect(add.body.summary).toBe('Add option "Almond" to "Milk"')
    expect((await m.post(`/proposals/${add.body.id}/apply`)).body.status).toBe('APPLIED')
    const price = await m.post('/proposals', {
      change: {
        operation: 'modifier.update',
        groupId: group,
        modifierId: ids.oat,
        fields: { priceDeltaMinor: 50 },
      },
    })
    expect(price.body.diff).toEqual([{ field: 'priceDeltaMinor', before: 75, after: 50 }])
    expect((await m.post(`/proposals/${price.body.id}/apply`)).body.status).toBe('APPLIED')
    const options = (await m.get(`/modifier-groups/${group}`)).body.modifiers
    const prices = Object.fromEntries(
      options.map((o: { name: string; priceDeltaMinor: number }) => [o.name, o.priceDeltaMinor]),
    )
    expect(prices).toEqual({ Whole: 0, Oat: 50, Almond: 75 })
    const bad = await m.post('/proposals', {
      change: {
        operation: 'variant.update',
        itemId: latte.id,
        variantId: ids.croissant,
        fields: { priceMinor: 1 },
      },
    })
    expect(bad.status).toBe(404)
  })

  it('with admin approval required, only the proposer signed in as themselves can approve', async () => {
    const { m, t, latte, manager } = await setup()
    expect(
      (await t.as(t.owner.caller).patch('', { writeApproval: 'ADMIN' })).body.writeApproval,
    ).toBe('ADMIN')
    const p = await m.post('/proposals', renameLatte(latte.id))
    expect(p.body.approvalRequired).toBe(true)
    const early = await m.post(`/proposals/${p.body.id}/apply`)
    expect([early.status, early.body.error.code]).toEqual([409, 'approval_required'])

    // Delegated access (an MCP client) can't approve, even as the same person.
    const delegated = createTalaApp<Cloudflare.Env>({
      db: testDb,
      auth: {
        name: 'delegated',
        authenticate: async () => ({
          kind: 'staff',
          subject: manager.subject,
          tenantId: t.tenantId,
          scopes: ['tala:read', 'tala:write'],
        }),
      },
    })
    const viaClient = await delegated.request(
      `${t.base}/proposals/${p.body.id}/approve`,
      { method: 'POST' },
      env,
    )
    expect(viaClient.status).toBe(403)

    expect((await m.post(`/proposals/${p.body.id}/approve`)).body.status).toBe('APPROVED')
    expect((await m.post(`/proposals/${p.body.id}/apply`)).body.status).toBe('APPLIED')
  })
})
