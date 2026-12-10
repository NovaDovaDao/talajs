import { describe, expect, it } from 'vitest'
import { business, call, connect, mcpClient, person, req } from './helpers.js'

const names = async (client: Awaited<ReturnType<typeof mcpClient>>) =>
  (await client.listTools()).tools.map((t) => t.name)

describe('write tools', () => {
  it('lists only what the role and scopes allow', async () => {
    const b = await business()
    const staff = await mcpClient(await connect(await person([b.tenantId], 'STAFF')))
    const manager = await mcpClient(await connect(await person([b.tenantId], 'MANAGER')))
    const readOnly = await mcpClient(
      await connect(await person([b.tenantId], 'OWNER'), { scope: 'tala:read offline_access' }),
    )

    const s = await names(staff)
    expect(s).toEqual(expect.arrayContaining(['propose_stock_adjustment', 'apply_proposal']))
    expect(s).not.toContain('propose_item_change')
    expect(await names(manager)).toEqual(
      expect.arrayContaining([
        'propose_item_change',
        'propose_modifier_group_change',
        'propose_category_change',
        'propose_promotion_change',
      ]),
    )
    const r = await names(readOnly)
    expect(r).toContain('list_items')
    expect(r.filter((n) => n.startsWith('propose_') || n.endsWith('_proposal'))).toEqual([])

    const apply = (await manager.listTools()).tools.find((t) => t.name === 'apply_proposal')
    expect(apply?.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false })
  })

  it('proposes, then applies once the person says yes', async () => {
    const b = await business()
    const who = await person([b.tenantId], 'MANAGER')
    const client = await mcpClient(await connect(who))
    const oat = b.milk.modifiers[1].id

    const proposed = await call(client, 'propose_modifier_group_change', {
      change: {
        operation: 'modifier.update',
        groupId: b.milk.id,
        modifierId: oat,
        fields: { priceDeltaMinor: 50 },
      },
    })
    expect(proposed.isError).toBe(false)
    expect(proposed.data).toMatchObject({
      summary: 'Change option "Oat" in "Milk": price change',
      changes: [
        {
          field: 'priceDeltaMinor',
          before: { minor: 75, formatted: '$0.75' },
          after: { minor: 50, formatted: '$0.50' },
        },
      ],
      approval: 'chat',
    })
    expect(proposed.data.nextStep).toMatch(/explicit yes/)
    // Nothing has changed yet.
    expect(
      (await b.op('GET', `/modifier-groups/${b.milk.id}`)).json.modifiers[1].priceDeltaMinor,
    ).toBe(75)

    const applied = await call(client, 'apply_proposal', { proposalId: proposed.data.proposalId })
    expect(applied.data.status).toBe('APPLIED')
    expect(
      (await b.op('GET', `/modifier-groups/${b.milk.id}`)).json.modifiers[1].priceDeltaMinor,
    ).toBe(50)

    const audit = await b.op('GET', `/audit-log?subjectId=${proposed.data.proposalId}`)
    expect(audit.json.data.map((e: { action: string }) => e.action)).toEqual([
      'proposal.applied',
      'proposal.created',
    ])
    expect(audit.json.data[0].details.clientId).toBeTruthy()
  })

  it('lists promotions, and pauses or adds them through proposals', async () => {
    const b = await business()
    const promo = (
      await b.op('POST', '/promotions', {
        name: 'Pastry week',
        reward: { kind: 'percent_off', bps: 1000 },
      })
    ).json
    const client = await mcpClient(await connect(await person([b.tenantId], 'MANAGER')))

    const listed = await call(client, 'list_promotions', {})
    expect(listed.data.results).toEqual([
      expect.objectContaining({
        id: promo.id,
        name: 'Pastry week',
        status: 'ACTIVE',
        uses: 0,
        discountGiven: { minor: 0, formatted: '$0.00' },
      }),
    ])

    const pause = await call(client, 'propose_promotion_change', {
      change: {
        operation: 'promotion.update',
        promotionId: promo.id,
        fields: { status: 'PAUSED' },
      },
    })
    expect(pause.data).toMatchObject({
      summary: 'Pause promotion "Pastry week"',
      changes: [{ field: 'status', before: 'ACTIVE', after: 'PAUSED' }],
    })
    await call(client, 'apply_proposal', { proposalId: pause.data.proposalId })
    expect((await b.op('GET', `/promotions/${promo.id}`)).json.status).toBe('PAUSED')

    const add = await call(client, 'propose_promotion_change', {
      change: {
        operation: 'promotion.create',
        promotion: {
          name: 'Happy hour',
          conditions: [{ kind: 'schedule', days: [1, 2, 3, 4, 5], from: '15:00', to: '17:00' }],
          reward: { kind: 'percent_off', bps: 2000 },
        },
      },
    })
    expect(add.data.summary).toBe('Add promotion "Happy hour"')
    const applied = await call(client, 'apply_proposal', { proposalId: add.data.proposalId })
    expect(applied.data.status).toBe('APPLIED')
    expect((await call(client, 'list_promotions', {})).data.results).toHaveLength(2)
  })

  it('with admin approval required, the connection cannot approve its own proposal', async () => {
    const b = await business()
    await b.op('PATCH', '', { writeApproval: 'ADMIN' })
    const who = await person([b.tenantId], 'STAFF')
    const client = await mcpClient(await connect(who))
    const proposed = await call(client, 'propose_stock_adjustment', {
      stockLevelId: b.beans.id,
      kind: 'receive',
      quantity: 5,
      note: 'Delivery',
    })
    expect(proposed.data).toMatchObject({
      approval: 'admin',
      summary: 'Receive "Espresso beans (Bourbon)" by +5',
    })
    expect(proposed.data.approveUrl).toBe(
      `https://cafe.example/admin/t/${b.tenantId}/proposals/${proposed.data.proposalId}`,
    )

    const early = await call(client, 'apply_proposal', { proposalId: proposed.data.proposalId })
    expect(early).toMatchObject({ isError: true, data: { error: 'approval_required' } })

    // The person approves in the admin, signed in as themselves (cookie session).
    const approve = await req('POST', `${b.base}/proposals/${proposed.data.proposalId}/approve`, {
      cookie: who.cookie,
    })
    expect(approve.json.status).toBe('APPROVED')
    expect(
      (await call(client, 'apply_proposal', { proposalId: proposed.data.proposalId })).data.status,
    ).toBe('APPLIED')
    expect((await b.op('GET', `/stock-levels/${b.beans.id}`)).json.onHand).toBe(17)
  })
})
