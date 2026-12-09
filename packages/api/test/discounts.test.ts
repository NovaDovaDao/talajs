import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { cafe } from './fixtures.js'

/** The café, a barista and a manager with register PINs, and an order of 2 croissants + a latte. */
async function setup() {
  const ctx = await cafe()
  const { t, api, store, ids } = ctx
  const barista = await t.member('STAFF')
  const manager = await t.member('MANAGER')
  const profile = async (name: string, membershipId: string, pin: string) => {
    const p = (await api.post('/staff', { displayName: name, storeIds: [store.id], membershipId }))
      .body
    await api.put(`/staff/${p.id}/pin`, { pin })
    return p
  }
  const ana = await profile('Ana', barista.membershipId, '1111')
  const mia = await profile('Mia', manager.membershipId, '2222')
  const staff = t.as(barista.caller)
  // Croissants 2 × 350 = 700, latte 450 (single shot): 1150, tax 8.25% = 95 → 1245.
  const order = (
    await staff.post('/orders', {
      storeId: store.id,
      lines: [
        { variantId: ids.croissant, quantity: 2 },
        { variantId: ids.latte12, modifierIds: [ids.single] },
      ],
    })
  ).body
  expect(order.totalMinor).toBe(1245)
  const discount = (who: typeof staff, body: Record<string, unknown>) =>
    who.post(`/orders/${order.id}/discounts`, { reason: 'Regular customer', ...body })
  return { ...ctx, staff, ana, mia, order, discount }
}

describe('manual discounts', () => {
  it('take a percentage off a line, up to the staff limit', async () => {
    const { staff, order, discount } = await setup()
    const croissants = order.lines[0].id
    const res = await discount(staff, { lineId: croissants, kind: 'PERCENT', value: 1000 })
    expect(res.status).toBe(201)
    expect(res.body.lines[0]).toMatchObject({ lineTotalMinor: 700, discountMinor: 70 })
    expect(res.body.discounts).toMatchObject([
      {
        lineId: croissants,
        source: 'MANUAL',
        label: 'Regular customer',
        kind: 'PERCENT',
        value: 1000,
        amountMinor: 70,
        approvedBy: null,
      },
    ])
    // 1080 + tax 89 (89.1).
    expect(res.body).toMatchObject({ discountMinor: 70, subtotalMinor: 1080, totalMinor: 1169 })
  })

  it("need a manager's PIN over the limit, and count everything already taken off", async () => {
    const { staff, order, discount, mia } = await setup()
    const over = await discount(staff, { kind: 'PERCENT', value: 1500 })
    expect(over.status).toBe(403)
    expect(over.body.error).toMatchObject({
      code: 'approval_required',
      details: { limitBps: 1000 },
    })

    // Two 10%s are 20%: the second needs approval too.
    expect((await discount(staff, { kind: 'PERCENT', value: 1000 })).status).toBe(201)
    expect((await discount(staff, { kind: 'PERCENT', value: 1000 })).status).toBe(403)

    const own = await discount(staff, { kind: 'PERCENT', value: 1000, approvalPin: '1111' })
    expect([own.status, own.body.error.message]).toEqual([403, "That PIN isn't a manager's"])
    expect(
      (await discount(staff, { kind: 'PERCENT', value: 1000, approvalPin: '9999' })).status,
    ).toBe(403)

    const approved = await discount(staff, { kind: 'PERCENT', value: 1000, approvalPin: '2222' })
    expect(approved.status).toBe(201)
    expect(approved.body.discounts[1]).toMatchObject({ approvedBy: `staff:${mia.id}` })
    // 10% of 1150 = 115, then 10% of 1035 = 104 (103.5): 219 off.
    expect(approved.body.discountMinor).toBe(219)
    expect(order.id).toBe(approved.body.id)
  })

  it('share an order discount over the lines, and managers have no limit', async () => {
    const { api, order, discount } = await setup()
    const res = await discount(api, { kind: 'AMOUNT', value: 500, reason: "Manager's call" })
    expect(res.status).toBe(201)
    // 500 of 1150: 700 → 304.35, 450 → 195.65; largest remainder: 304 / 196.
    expect(res.body.lines.map((l: { discountMinor: number }) => l.discountMinor)).toEqual([
      304, 196,
    ])
    expect(res.body).toMatchObject({ discountMinor: 500, subtotalMinor: 650 })
    expect(res.body.subtotalMinor + res.body.taxMinor).toBe(res.body.totalMinor)
    expect(order.id).toBeTruthy()
  })

  it('follow the order: a percentage grows with new lines, and comes off when removed', async () => {
    const { staff, order, discount, ids } = await setup()
    const added = (await discount(staff, { kind: 'PERCENT', value: 1000 })).body
    expect(added.discountMinor).toBe(115)
    const more = await staff.post(`/orders/${order.id}/lines`, {
      lines: [{ variantId: ids.croissant }],
    })
    expect(more.body).toMatchObject({ discountMinor: 150 }) // 10% of 1500
    expect(more.body.discounts[0].amountMinor).toBe(150)

    const removed = await staff.del(`/orders/${order.id}/discounts/${added.discounts[0].id}`)
    expect(removed.status).toBe(200)
    expect(removed.body).toMatchObject({ discounts: [], discountMinor: 0 })
  })

  it('are retry-safe, and refused when nothing is left or the order would be overpaid', async () => {
    const { api, staff, order, discount } = await setup()
    const id = uuidv7()
    expect((await discount(staff, { id, kind: 'AMOUNT', value: 100 })).status).toBe(201)
    const again = await discount(staff, { id, kind: 'AMOUNT', value: 100 })
    expect([again.status, again.body.discounts.length]).toEqual([200, 1])

    const line = order.lines[1].id
    expect((await discount(api, { lineId: line, kind: 'PERCENT', value: 10_000 })).status).toBe(201)
    const nothing = await discount(api, { lineId: line, kind: 'AMOUNT', value: 1 })
    expect([nothing.status, nothing.body.error.message]).toEqual([
      422,
      'There is nothing left to discount',
    ])

    const current = (await api.get(`/orders/${order.id}`)).body
    await api.post(`/orders/${order.id}/payments`, {
      method: 'CASH',
      amountMinor: current.balanceDueMinor,
    })
    const overpaid = await discount(api, { kind: 'AMOUNT', value: 100 })
    expect(overpaid.status).toBe(409)
  })

  it("use the business's limit and reasons", async () => {
    const { api, staff, discount } = await setup()
    const tenant = (await api.get('')).body
    expect(tenant).toMatchObject({
      staffDiscountLimitBps: 1000,
      discountReasons: ['Staff meal', 'Regular customer', 'Made wrong', "Manager's call"],
    })
    const updated = await api.patch('', {
      staffDiscountLimitBps: 2500,
      discountReasons: ['Staff meal', 'Birthday'],
    })
    expect(updated.body).toMatchObject({
      staffDiscountLimitBps: 2500,
      discountReasons: ['Staff meal', 'Birthday'],
    })
    expect((await discount(staff, { kind: 'PERCENT', value: 2500 })).status).toBe(201)
  })
})
