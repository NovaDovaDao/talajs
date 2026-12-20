import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { today } from '../src/lib/business-day.js'
import { cafe, farCutoff } from './fixtures.js'

describe('close-out', () => {
  it("adds up the day's sales, cash, discounts and voids, and records the count", async () => {
    const { t, api, store, ids } = await cafe({ dayCutoffMinutes: farCutoff() })
    const day = today(store.timezone, store.dayCutoffMinutes)
    const barista = await t.member('STAFF')
    const staff = t.as(barista.caller)
    const order = (lines: unknown[]) =>
      staff.post('/orders', { storeId: store.id, lines }).then((r) => r.body)

    // Two croissants (700, then voided) + a latte (450), 10% off.
    const a = await order([
      { variantId: ids.croissant, quantity: 2 },
      { variantId: ids.latte12, modifierIds: [ids.single] },
    ])
    const croissantLine = a.lines[0].id
    const split = (
      await api.post(`/orders/${a.id}/lines/${croissantLine}/void`, { reason: 'Dropped' })
    ).body
    expect(split.status).toBe('OPEN')
    const discounted = (
      await staff.post(`/orders/${a.id}/discounts`, {
        reason: 'Regular',
        kind: 'PERCENT',
        value: 1000,
      })
    ).body
    const total = discounted.totalMinor
    const payment = uuidv7()
    await staff.post(`/orders/${a.id}/payments`, {
      id: payment,
      method: 'CASH',
      amountMinor: total,
      tipMinor: 100,
    })
    expect((await staff.post(`/orders/${a.id}/complete`, {})).status).toBe(200)
    await api.post(`/orders/${a.id}/refunds`, { paymentId: payment, amountMinor: 50, reason: 'x' })

    // Paid on the card terminal.
    const card = (await api.get('/payment-types')).body.data[0]
    const b = await order([{ variantId: ids.croissant }])
    await staff.post(`/orders/${b.id}/payments`, {
      method: 'CARD',
      amountMinor: b.totalMinor,
      paymentTypeId: card.id,
    })
    await staff.post(`/orders/${b.id}/complete`, {})

    // Voided whole, and one tab still open.
    const c = await order([{ variantId: ids.croissant }])
    await api.post(`/orders/${c.id}/void`, { reason: 'Walked out' })
    const tab = await order([{ variantId: ids.croissant }])

    expect((await staff.get(`/reports/close-out?storeId=${store.id}&date=${day}`)).status).toBe(403)
    const res = await api.get(`/reports/close-out?storeId=${store.id}&date=${day}`)
    expect(res.status).toBe(200)
    const r = res.body
    expect(r).toMatchObject({ date: day, currency: 'USD', over: false, closed: null })
    expect(r.sales).toMatchObject({
      orders: 2,
      totalMinor: total + b.totalMinor,
      tipMinor: 100,
      refundedMinor: 50,
    })
    expect(r.payments).toMatchObject([
      { key: 'CASH', label: 'Cash', count: 1, amountMinor: total, tipMinor: 100 },
      { key: `type:${card.id}`, label: 'Card', count: 1, amountMinor: b.totalMinor },
    ])
    expect(r.cash).toEqual({
      takenMinor: total + 100,
      refundedMinor: 50,
      expectedMinor: total + 50,
    })
    expect(r.discounts).toMatchObject([{ label: 'Regular', source: 'MANUAL', count: 1 }])
    expect(r.discountsByStaff).toMatchObject([{ actor: expect.any(String), count: 1 }])
    expect(r.voids).toMatchObject({
      orders: 1,
      ordersMinor: c.totalMinor,
      lines: 1,
      linesMinor: 700,
    })
    expect(r.openTabs).toEqual({ count: 1, balanceMinor: tab.totalMinor })

    // Counting 10 short.
    const closed = await api.post('/reports/close-out', {
      storeId: store.id,
      date: day,
      countedCashMinor: total + 40,
      note: 'Short ten cents',
    })
    expect(closed.status).toBe(200)
    expect(closed.body.closed).toMatchObject({
      countedCashMinor: total + 40,
      differenceMinor: -10,
      note: 'Short ten cents',
    })
    const log = (await api.get('/audit-log')).body.data
    expect(log[0]).toMatchObject({ action: 'day.closed', subjectId: store.id })

    // Another day is untouched.
    const other = (await api.get(`/reports/close-out?storeId=${store.id}&date=2020-01-01`)).body
    expect(other).toMatchObject({ over: true, closed: null, sales: { orders: 0 } })
  })
})
