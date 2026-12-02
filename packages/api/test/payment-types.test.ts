import { describe, expect, it } from 'vitest'
import { cafe } from './fixtures.js'

/** An order of one croissant (379 with tax). */
async function order(ctx: Awaited<ReturnType<typeof cafe>>) {
  return (
    await ctx.api.post('/orders', {
      storeId: ctx.store.id,
      lines: [{ variantId: ctx.ids.croissant }],
    })
  ).body
}

describe('payment types', () => {
  it('starts every business with "Card", and only owners change them', async () => {
    const ctx = await cafe()
    const types = (await ctx.api.get('/payment-types')).body.data
    expect(types).toMatchObject([{ name: 'Card', method: 'CARD', requireReference: false }])

    const staff = ctx.t.as((await ctx.t.member('STAFF')).caller)
    expect((await staff.get('/payment-types')).body.data).toHaveLength(1)
    const manager = ctx.t.as((await ctx.t.member('MANAGER')).caller)
    expect((await manager.post('/payment-types', { name: 'Voucher' })).status).toBe(403)

    const transfer = await ctx.api.post('/payment-types', {
      name: 'Bank transfer',
      method: 'OTHER',
      requireReference: true,
    })
    expect(transfer.status).toBe(201)
    expect(transfer.body).toMatchObject({ position: 1, archivedAt: null })
    expect((await ctx.api.post('/payment-types', { name: 'Cash', method: 'CASH' })).status).toBe(
      400,
    )
  })

  it('records payments by type, checks the reference rule, and labels them', async () => {
    const ctx = await cafe()
    const card = (await ctx.api.get('/payment-types')).body.data[0]
    const transfer = (
      await ctx.api.post('/payment-types', {
        name: 'Bank transfer',
        method: 'OTHER',
        requireReference: true,
      })
    ).body
    const o = await order(ctx)
    const pay = (body: object) => ctx.api.post(`/orders/${o.id}/payments`, body)

    expect(
      (await pay({ method: 'CARD', amountMinor: 100, paymentTypeId: transfer.id })).status,
    ).toBe(422)
    const noRef = await pay({ method: 'OTHER', amountMinor: 100, paymentTypeId: transfer.id })
    expect(noRef.status).toBe(422)
    expect(noRef.body.error.message).toMatch(/reference for "Bank transfer"/)

    await pay({ method: 'CASH', amountMinor: 100 })
    await pay({ method: 'CARD', amountMinor: 150, paymentTypeId: card.id })
    const done = await pay({
      method: 'OTHER',
      amountMinor: 129,
      paymentTypeId: transfer.id,
      reference: 'TR-88',
    })
    expect(done.status, JSON.stringify(done.body)).toBe(201)
    expect(done.body.balanceDueMinor).toBe(0)
    expect(
      done.body.payments.map((p: any) => [p.label, p.provider, p.paymentTypeId, p.reference]),
    ).toEqual([
      ['Cash', null, null, null],
      ['Card', 'external', card.id, null],
      ['Bank transfer', 'external', transfer.id, 'TR-88'],
    ])

    // An archived type is no longer offered.
    await ctx.api.del(`/payment-types/${transfer.id}`)
    const o2 = await order(ctx)
    const archived = await ctx.api.post(`/orders/${o2.id}/payments`, {
      method: 'OTHER',
      amountMinor: 100,
      paymentTypeId: transfer.id,
      reference: 'x',
    })
    expect(archived.status).toBe(409)
  })

  it('files card payments from older registers under the matching type', async () => {
    const ctx = await cafe()
    const o = await order(ctx)
    const res = await ctx.api.post(`/orders/${o.id}/payments`, {
      method: 'CARD',
      amountMinor: 379,
      external: true,
    })
    expect(res.body.payments[0]).toMatchObject({ label: 'Card', provider: 'external' })
    expect(res.body.payments[0].paymentTypeId).toBeTruthy()
  })

  it('tells payment types apart in the sales report', async () => {
    const ctx = await cafe()
    const card = (await ctx.api.get('/payment-types')).body.data[0]
    const transfer = (
      await ctx.api.post('/payment-types', { name: 'Bank transfer', method: 'OTHER' })
    ).body
    for (const [method, typeId] of [
      ['CASH', null],
      ['CARD', card.id],
      ['CARD', card.id],
      ['OTHER', transfer.id],
    ] as const) {
      const o = await order(ctx)
      await ctx.api.post(`/orders/${o.id}/payments`, {
        method,
        amountMinor: 379,
        ...(typeId ? { paymentTypeId: typeId } : {}),
      })
      await ctx.api.post(`/orders/${o.id}/complete`, {})
    }
    const today = new Date().toISOString().slice(0, 10)
    const report = await ctx.api.get(
      `/reports/sales?storeId=${ctx.store.id}&from=${today}&to=${today}&groupBy=payment_method`,
    )
    expect(report.body.rows.map((r: any) => [r.key, r.label, r.count, r.amountMinor])).toEqual([
      [`type:${card.id}`, 'Card', 2, 758],
      [`type:${transfer.id}`, 'Bank transfer', 1, 379],
      ['CASH', 'Cash', 1, 379],
    ])
  })
})
