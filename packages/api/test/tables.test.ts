import { describe, expect, it } from 'vitest'
import { today } from '../src/lib/business-day.js'
import { cafe, farCutoff } from './fixtures.js'

const latte = (ids: { latte12: string; single: string }) => ({
  variantId: ids.latte12,
  modifierIds: [ids.single],
})

async function floor() {
  const ctx = await cafe({ dayCutoffMinutes: farCutoff() })
  const { api, store } = ctx
  const patio = (await api.post('/floor-sections', { storeId: store.id, name: 'Patio' })).body
  const bar = (await api.post('/floor-sections', { storeId: store.id, name: 'Bar', position: 1 }))
    .body
  const t1 = (
    await api.post('/floor-tables', {
      sectionId: patio.id,
      name: 'T1',
      seats: 4,
      grid: { row: 1, col: 1, w: 2 },
    })
  ).body
  const t2 = (
    await api.post('/floor-tables', { sectionId: patio.id, name: 'T2', kind: 'BOOTH', position: 1 })
  ).body
  const seat = (await api.post('/floor-tables', { sectionId: bar.id, name: 'B1', kind: 'SEAT' }))
    .body
  const tab = async (tabName: string, tableId: string | null, lines: unknown[] = []) =>
    (await api.post('/orders', { storeId: store.id, isTab: true, tabName, tableId, lines })).body
  return { ...ctx, patio, bar, t1, t2, seat, tab }
}

describe('sections and tables', () => {
  it('sets up a floor and checks names, stores and grid spots', async () => {
    const { api, store, patio, t1, t2 } = await floor()
    expect(patio).toMatchObject({ storeId: store.id, name: 'Patio', position: 0, archivedAt: null })
    expect(t1).toMatchObject({
      storeId: store.id,
      sectionId: patio.id,
      kind: 'TABLE',
      seats: 4,
      grid: { row: 1, col: 1, w: 2, h: 1 },
    })
    expect(t2).toMatchObject({ kind: 'BOOTH', seats: 2, grid: null })

    // One name per store.
    const dup = await api.post('/floor-tables', { sectionId: patio.id, name: 'T1' })
    expect(dup.status).toBe(409)
    // Two tables can't share a spot.
    const overlap = await api.patch(`/floor-tables/${t2.id}`, { grid: { row: 1, col: 2 } })
    expect(overlap.status).toBe(409)
    expect(overlap.body.error.message).toContain('T1')
    const moved = await api.patch(`/floor-tables/${t2.id}`, { grid: { row: 1, col: 3 } })
    expect(moved.body.grid).toEqual({ row: 1, col: 3, w: 1, h: 1 })
    expect((await api.patch(`/floor-tables/${t2.id}`, { grid: null })).body.grid).toBeNull()
    // Grid spots are whole: no column without a row.
    expect((await api.patch(`/floor-tables/${t2.id}`, { grid: { col: 2 } })).status).toBe(400)

    const listed = (await api.get(`/floor-tables?storeId=${store.id}`)).body.data
    expect(listed).toHaveLength(3)

    // A section with tables can't be archived.
    expect((await api.del(`/floor-sections/${patio.id}`)).status).toBe(409)
  })

  it('shows the floor with open tabs, and keeps tables in their store', async () => {
    const { api, store, t1, seat, tab, ids } = await floor()
    const first = await tab('Ana', t1.id, [latte(ids)])
    await tab('Bar regular', null)
    expect(first).toMatchObject({ tableId: t1.id, tableName: 'T1', mergedIntoId: null })

    const view = (await api.get(`/stores/${store.id}/floor`)).body
    expect(view.sections.map((s: { name: string }) => s.name)).toEqual(['Patio', 'Bar'])
    expect(view.tables.map((x: { name: string }) => x.name)).toEqual(['B1', 'T1', 'T2'])
    expect(view.tabs).toHaveLength(2)
    expect(view.tabs[0]).toMatchObject({
      id: first.id,
      tableId: t1.id,
      tabName: 'Ana',
      totalMinor: first.totalMinor,
      balanceDueMinor: first.totalMinor,
      lastLineAt: expect.any(String),
    })
    expect(view.tabs[1]).toMatchObject({ tableId: null, lastLineAt: null })

    // Move the tab to a bar seat.
    const moved = await api.patch(`/orders/${first.id}`, { tableId: seat.id })
    expect(moved.body).toMatchObject({ tableId: seat.id, tableName: 'B1' })
    const list = (await api.get(`/orders?storeId=${store.id}`)).body.data
    expect(list.find((o: { id: string }) => o.id === first.id).tableName).toBe('B1')

    // A table with an open tab can't be archived.
    expect((await api.del(`/floor-tables/${seat.id}`)).status).toBe(409)

    // A table from another store is refused.
    const other = (await api.post('/stores', { name: 'Second', slug: 'second', currency: 'USD' }))
      .body
    const away = (await api.post('/floor-sections', { storeId: other.id, name: 'Patio' })).body
    expect(away.name).toBe('Patio')
    const awayTable = (await api.post('/floor-tables', { sectionId: away.id, name: 'T1' })).body
    const wrong = await api.post('/orders', {
      storeId: store.id,
      isTab: true,
      tabName: 'Nope',
      tableId: awayTable.id,
    })
    expect(wrong.status).toBe(404)
  })
})

describe('moving lines', () => {
  it('moves lines to another tab, with their manual discounts', async () => {
    const { api, t1, t2, tab, ids, croissants, onHand } = await floor()
    const from = await tab('Ana', t1.id, [
      latte(ids),
      { variantId: ids.croissant, modifierIds: [], quantity: 2 },
    ])
    const to = await tab('Ben', t2.id)
    const pastry = from.lines[1].id
    const discounted = await api.post(`/orders/${from.id}/discounts`, {
      lineId: pastry,
      kind: 'PERCENT',
      value: 1000,
      reason: 'Regular',
    })
    expect(discounted.status).toBe(201)
    const before = await onHand(croissants.id)

    const res = await api.post(`/orders/${from.id}/move-lines`, {
      lineIds: [pastry],
      to: { orderId: to.id },
    })
    expect(res.status).toBe(200)
    expect(res.body.from.lines.map((l: { id: string }) => l.id)).toEqual([from.lines[0].id])
    expect(res.body.to.lines.map((l: { id: string }) => l.id)).toEqual([pastry])
    expect(res.body.to.discounts).toHaveLength(1)
    expect(res.body.to.discountMinor).toBe(70)
    expect(res.body.from.discountMinor).toBe(0)
    expect(res.body.to.subtotalMinor).toBe(630)
    // Stock was taken once and stays taken.
    expect(await onHand(croissants.id)).toBe(before)
  })

  it('moves lines to a new tab at a table', async () => {
    const { api, t1, t2, tab, ids } = await floor()
    const from = await tab('Table 1', t1.id, [latte(ids), latte(ids)])
    const res = await api.post(`/orders/${from.id}/move-lines`, {
      expectedVersion: from.version,
      lineIds: [from.lines[1].id],
      to: { newTab: { tabName: 'Carla', tableId: t2.id } },
    })
    expect(res.status).toBe(200)
    expect(res.body.to).toMatchObject({
      isTab: true,
      tabName: 'Carla',
      tableId: t2.id,
      totalMinor: res.body.from.totalMinor,
    })
    expect(res.body.to.number).not.toBe(from.number)

    // A stale version is refused.
    const stale = await api.post(`/orders/${from.id}/move-lines`, {
      expectedVersion: from.version,
      lineIds: [from.lines[0].id],
      to: { orderId: res.body.to.id },
    })
    expect(stale.status).toBe(409)
  })

  it('refuses moves that would leave a tab overpaid, and voided lines', async () => {
    const { api, t1, t2, tab, ids } = await floor()
    const from = await tab('Ana', t1.id, [latte(ids), latte(ids)])
    const to = await tab('Ben', t2.id)
    const paid = await api.post(`/orders/${from.id}/payments`, {
      method: 'CASH',
      amountMinor: from.totalMinor - 100,
    })
    expect(paid.status).toBe(201)
    const overpaid = await api.post(`/orders/${from.id}/move-lines`, {
      lineIds: [from.lines[1].id],
      to: { orderId: to.id },
    })
    expect(overpaid.status).toBe(409)
    expect(overpaid.body.error.message).toContain('overpaid')

    const fresh = await tab('Cy', null, [latte(ids), latte(ids)])
    await api.post(`/orders/${fresh.id}/lines/${fresh.lines[0].id}/void`, { reason: 'Spilled' })
    const voided = await api.post(`/orders/${fresh.id}/move-lines`, {
      lineIds: [fresh.lines[0].id],
      to: { orderId: to.id },
    })
    expect(voided.status).toBe(409)

    const self = await api.post(`/orders/${fresh.id}/move-lines`, {
      lineIds: [fresh.lines[1].id],
      to: { orderId: fresh.id },
    })
    expect(self.status).toBe(422)
  })

  it('works automatic promotions out again on both tabs', async () => {
    const { api, store, croissant, tab, ids } = await floor()
    await api.post('/promotions', {
      name: 'Pastry week',
      reward: { kind: 'percent_off', bps: 2000, target: { itemIds: [croissant.id] } },
    })
    const from = await tab('Ana', null, [{ variantId: ids.croissant, modifierIds: [] }])
    expect(from.discountMinor).toBe(70)
    const to = (
      await api.post('/orders', { storeId: store.id, isTab: true, tabName: 'Ben', lines: [] })
    ).body
    const res = await api.post(`/orders/${from.id}/move-lines`, {
      lineIds: [from.lines[0].id],
      to: { orderId: to.id },
    })
    expect(res.status).toBe(200)
    expect(res.body.from.discountMinor).toBe(0)
    expect(res.body.to.discountMinor).toBe(70)
  })
})

describe('merging and handing off', () => {
  it('merges a tab into another and leaves it voided as merged', async () => {
    const { api, store, t1, t2, tab, ids } = await floor()
    const from = await tab('Ana', t1.id, [latte(ids)])
    const into = await tab('Ben', t2.id, [latte(ids)])
    const res = await api.post(`/orders/${from.id}/merge`, { intoOrderId: into.id })
    expect(res.status).toBe(200)
    expect(res.body.id).toBe(into.id)
    expect(res.body.lines).toHaveLength(2)
    expect(res.body.totalMinor).toBe(from.totalMinor + into.totalMinor)

    const merged = (await api.get(`/orders/${from.id}`)).body
    expect(merged).toMatchObject({
      status: 'VOIDED',
      mergedIntoId: into.id,
      voidReason: 'Merged into Ben',
      lines: [],
    })
    const view = (await api.get(`/stores/${store.id}/floor`)).body
    expect(view.tabs.map((x: { id: string }) => x.id)).toEqual([into.id])

    // Merging a closed tab, or one with payments, is refused.
    expect((await api.post(`/orders/${from.id}/merge`, { intoOrderId: into.id })).status).toBe(409)
    const paid = await tab('Cy', null, [latte(ids)])
    await api.post(`/orders/${paid.id}/payments`, { method: 'CASH', amountMinor: 100 })
    const refused = await api.post(`/orders/${paid.id}/merge`, { intoOrderId: into.id })
    expect(refused.status).toBe(409)
    expect(refused.body.error.message).toContain('payments')
  })

  it("doesn't count a merged tab as a void at close-out", async () => {
    const { api, store, tab, ids } = await floor()
    const from = await tab('Ana', null, [latte(ids)])
    const into = await tab('Ben', null, [latte(ids)])
    await api.post(`/orders/${from.id}/merge`, { intoOrderId: into.id })
    const day = today(store.timezone, store.dayCutoffMinutes)
    const report = (await api.get(`/reports/close-out?storeId=${store.id}&date=${day}`)).body
    expect(report.voids).toMatchObject({ orders: 0, ordersMinor: 0 })
  })

  it('hands tabs to another server', async () => {
    const { api, store, tab } = await floor()
    const rosa = (await api.post('/staff', { displayName: 'Rosa', storeIds: [store.id] })).body
    const a = await tab('Ana', null)
    const b = await tab('Ben', null)
    const res = await api.post('/orders/hand-off', {
      orderIds: [a.id, b.id],
      staffProfileId: rosa.id,
    })
    expect(res.status).toBe(200)
    const view = (await api.get(`/stores/${store.id}/floor`)).body
    expect(view.tabs.map((x: { staffName: string }) => x.staffName)).toEqual(['Rosa', 'Rosa'])
    expect(view.staff).toEqual([{ id: rosa.id, name: 'Rosa', working: false }])
    expect((await api.get(`/orders/${a.id}`)).body.version).toBe(a.version + 1)

    const unknown = await api.post('/orders/hand-off', {
      orderIds: [a.id],
      staffProfileId: '01900000-0000-7000-8000-000000000000',
    })
    expect(unknown.status).toBe(404)
  })

  it('shows the table on kitchen tickets', async () => {
    const { api, store, t1, tab, ids } = await floor()
    await api.patch(`/stores/${store.id}`, { kitchenScreen: true })
    await tab('Ana', t1.id, [latte(ids)])
    const kitchen = (await api.get(`/kitchen?storeId=${store.id}`)).body
    expect(kitchen.tickets[0]).toMatchObject({ tabName: 'Ana', tableName: 'T1' })
  })
})
