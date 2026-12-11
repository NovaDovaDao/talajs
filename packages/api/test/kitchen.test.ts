import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { cafe } from './fixtures.js'

describe('kitchen screen', () => {
  it('shows lines to make, longest waiting first, and marks them made', async () => {
    const { t, api, store, ids } = await cafe()
    const staff = t.as((await t.member('STAFF')).caller)
    const screen = () =>
      staff.get(`/kitchen?storeId=${store.id}`).then((r) => {
        expect(r.status).toBe(200)
        return r.body
      })

    // Off until a manager turns it on; what was sold before doesn't show up.
    const before = (
      await staff.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
    ).body
    expect(await screen()).toEqual({ enabled: false, tickets: [], done: [] })
    expect((await staff.patch(`/stores/${store.id}`, { kitchenScreen: true })).status).toBe(403)
    const on = await api.patch(`/stores/${store.id}`, { kitchenScreen: true })
    expect(on.body.kitchenSince).toEqual(expect.any(String))
    // Turning it on again keeps the original time.
    const repeat = await api.patch(`/stores/${store.id}`, { kitchenScreen: true })
    expect(repeat.body.kitchenSince).toBe(on.body.kitchenSince)
    expect((await screen()).tickets).toEqual([])
    expect(before.id).toBeDefined()

    const first = (
      await staff.post('/orders', {
        storeId: store.id,
        isTab: true,
        tabName: 'Table 4',
        lines: [
          { variantId: ids.latte12, modifierIds: [ids.single], note: 'Extra hot' },
          { variantId: ids.croissant, quantity: 2 },
        ],
      })
    ).body
    const second = (
      await staff.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
    ).body
    // A voided order never shows.
    const voided = (
      await staff.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
    ).body
    await api.post(`/orders/${voided.id}/void`, { reason: 'Mistake' })

    let s = await screen()
    expect(s.enabled).toBe(true)
    expect(s.tickets.map((x: { orderId: string }) => x.orderId)).toEqual([first.id, second.id])
    expect(s.tickets[0]).toMatchObject({ tabName: 'Table 4', status: 'OPEN' })
    expect(s.tickets[0].lines[0]).toMatchObject({
      itemName: expect.any(String),
      note: 'Extra hot',
      modifiers: [expect.any(String)],
      preparedAt: null,
    })
    expect(s.tickets[0].lines[0].categoryIds).toEqual(expect.any(Array))

    // The latte is made, then the rest: the ticket moves to done.
    const latte = first.lines[0].id
    const one = await staff.post('/kitchen/prepared', { orderId: first.id, lineIds: [latte] })
    expect(one.status).toBe(200)
    expect(one.body.lines.map((l: { preparedAt: string | null }) => !!l.preparedAt)).toEqual([
      false,
      true,
    ])
    expect((await staff.post('/kitchen/prepared', { orderId: first.id })).status).toBe(200)
    s = await screen()
    expect(s.tickets.map((x: { orderId: string }) => x.orderId)).toEqual([second.id])
    expect(s.done.map((x: { orderId: string }) => x.orderId)).toEqual([first.id])

    // A second round on the tab: only the new line is to make.
    const round = (
      await staff.post(`/orders/${first.id}/lines`, { lines: [{ variantId: ids.croissant }] })
    ).body
    s = await screen()
    const again = s.tickets.find((x: { orderId: string }) => x.orderId === first.id)
    expect(again.lines).toHaveLength(1)
    expect(again.lines[0]).toMatchObject({ id: round.lines[2].id, preparedAt: null })

    // Undo, and the errors.
    const undo = await staff.post('/kitchen/prepared', {
      orderId: first.id,
      lineIds: [latte],
      prepared: false,
    })
    expect(undo.body.lines[0]).toMatchObject({ id: latte, preparedAt: null })
    const bad = await staff.post('/kitchen/prepared', { orderId: first.id, lineIds: [uuidv7()] })
    expect(bad.status).toBe(422)
    expect((await staff.post('/kitchen/prepared', { orderId: voided.id })).status).toBe(409)
    expect((await staff.post('/kitchen/prepared', { orderId: uuidv7() })).status).toBe(404)
  })

  it('turns off, and starts again from scratch', async () => {
    const { api, store, ids } = await cafe()
    await api.patch(`/stores/${store.id}`, { kitchenScreen: true })
    await api.post('/orders', { storeId: store.id, lines: [{ variantId: ids.croissant }] })
    expect((await api.get(`/kitchen?storeId=${store.id}`)).body.tickets).toHaveLength(1)
    expect(
      (await api.patch(`/stores/${store.id}`, { kitchenScreen: false })).body.kitchenSince,
    ).toBe(null)
    expect((await api.get(`/kitchen?storeId=${store.id}`)).body.enabled).toBe(false)
    await api.patch(`/stores/${store.id}`, { kitchenScreen: true })
    expect((await api.get(`/kitchen?storeId=${store.id}`)).body.tickets).toEqual([])
  })
})
