import { describe, expect, it } from 'vitest'
import {
  inSchedule,
  type PromotionOrderLine,
  type PromotionRule,
  planPromotions,
} from './promotions.js'

const STORE = '0193a000-0000-7000-8000-000000000001'
const ESPRESSO = '0193a000-0000-7000-8000-0000000000e5'
const CROISSANT = '0193a000-0000-7000-8000-0000000000c1'

const usdcEspresso: PromotionRule = {
  id: '0193a000-0000-7000-8000-00000000a001',
  name: 'Free espresso with USDC',
  conditions: [{ kind: 'payment', method: 'CRYPTO', provider: 'usdc-base' }],
  reward: { kind: 'free_item', variantId: ESPRESSO, quantity: 1 },
  startsAt: null,
  endsAt: null,
  storeIds: null,
  priority: 0,
  status: 'ACTIVE',
}
const usdc = { method: 'CRYPTO', provider: 'usdc-base' }

let n = 0
const line = (variantId: string, price: number, extra: Partial<PromotionOrderLine> = {}) => ({
  id: `line-${++n}`,
  variantId,
  unitPriceMinor: price,
  modifiersTotalMinor: 0,
  quantity: 1,
  voided: false,
  discountMinor: 0,
  ...extra,
})
const order = (lines: PromotionOrderLine[], appliedPromotionIds: string[] = []) => ({
  storeId: STORE,
  lines,
  appliedPromotionIds,
})

describe('planPromotions', () => {
  it('adds the free item when paying the right way', () => {
    const plans = planPromotions([usdcEspresso], order([line(CROISSANT, 350)]), usdc)
    expect(plans).toEqual([
      {
        promotion: { id: usdcEspresso.id, name: usdcEspresso.name },
        discounts: [],
        add: { variantId: ESPRESSO, quantity: 1 },
      },
    ])
  })

  it('discounts an espresso already in the cart, but not its extras', () => {
    const espresso = line(ESPRESSO, 200, { quantity: 2, modifiersTotalMinor: 75 })
    const [plan] = planPromotions([usdcEspresso], order([line(CROISSANT, 350), espresso]), usdc)
    expect(plan?.discounts).toEqual([
      { lineId: espresso.id, kind: 'AMOUNT', value: 200, discountMinor: 200 },
    ])
    expect(plan?.add).toBeNull()
  })

  it('needs the right method and module', () => {
    const o = order([line(CROISSANT, 350)])
    expect(planPromotions([usdcEspresso], o, null)).toEqual([])
    expect(planPromotions([usdcEspresso], o, { method: 'CASH', provider: null })).toEqual([])
    expect(planPromotions([usdcEspresso], o, { method: 'CRYPTO', provider: 'other' })).toEqual([])
    // Without a module, the condition isn't one this version knows: the promotion doesn't apply.
    const anyCrypto = { ...usdcEspresso, conditions: [{ kind: 'payment', method: 'CRYPTO' }] }
    expect(planPromotions([anyCrypto], o, usdc)).toEqual([])
  })

  it("doesn't count the reward towards qualifying", () => {
    // Only an espresso: nothing else is being paid for.
    expect(planPromotions([usdcEspresso], order([line(ESPRESSO, 200)]), usdc)).toEqual([])
    expect(planPromotions([usdcEspresso], order([]), usdc)).toEqual([])
    // A minimum spend counts the rest of the order only.
    const min = {
      ...usdcEspresso,
      conditions: [...usdcEspresso.conditions, { kind: 'min_subtotal', minor: 400 }],
    }
    expect(planPromotions([min], order([line(ESPRESSO, 200), line(CROISSANT, 350)]), usdc)).toEqual(
      [],
    )
    expect(
      planPromotions(
        [min],
        order([line(ESPRESSO, 200), line(CROISSANT, 350, { quantity: 2 })]),
        usdc,
      ),
    ).toHaveLength(1)
  })

  it('respects status, stores, window, and applies once', () => {
    const o = order([line(CROISSANT, 350)])
    const now = new Date('2026-12-10T12:00:00Z')
    const plan = (rule: Partial<PromotionRule>, ord = o) =>
      planPromotions([{ ...usdcEspresso, ...rule }], ord, usdc, now)
    expect(plan({ status: 'PAUSED' })).toEqual([])
    expect(plan({ archivedAt: now })).toEqual([])
    expect(plan({ storeIds: ['0193a000-0000-7000-8000-000000000002'] })).toEqual([])
    expect(plan({ storeIds: [STORE] })).toHaveLength(1)
    expect(plan({ startsAt: '2026-12-11T00:00:00Z' })).toEqual([])
    expect(plan({ endsAt: '2026-12-10T12:00:00Z' })).toEqual([])
    expect(plan({ startsAt: '2026-12-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z' })).toHaveLength(
      1,
    )
    expect(plan({}, order(o.lines, [usdcEspresso.id]))).toEqual([])
  })

  it("skips kinds it doesn't know", () => {
    const o = order([line(CROISSANT, 350)])
    expect(
      planPromotions(
        [{ ...usdcEspresso, conditions: [...usdcEspresso.conditions, { kind: 'moon' }] }],
        o,
        usdc,
      ),
    ).toEqual([])
    expect(planPromotions([{ ...usdcEspresso, reward: { kind: 'moon' } }], o, usdc)).toEqual([])
  })

  it("doesn't discount a line twice", () => {
    const espresso = line(ESPRESSO, 200)
    const second = { ...usdcEspresso, id: '0193a000-0000-7000-8000-00000000a002', priority: -1 }
    const plans = planPromotions(
      [second, usdcEspresso],
      order([line(CROISSANT, 350), espresso]),
      usdc,
    )
    expect(plans.map((p) => [p.promotion.id, p.discounts.length, p.add])).toEqual([
      [usdcEspresso.id, 1, null],
      [second.id, 0, { variantId: ESPRESSO, quantity: 1 }],
    ])
    const discounted = line(ESPRESSO, 200, { discountMinor: 50 })
    expect(
      planPromotions([usdcEspresso], order([line(CROISSANT, 350), discounted]), usdc)[0]?.add,
    ).toEqual({ variantId: ESPRESSO, quantity: 1 })
  })
})

describe('codes and discount rewards', () => {
  const PASTRY = '0193a000-0000-7000-8000-0000000000ca'
  const code = (reward: unknown, conditions: unknown[] = []): PromotionRule => ({
    ...usdcEspresso,
    id: '0193a000-0000-7000-8000-00000000c0de',
    name: 'WELCOME10',
    trigger: 'CODE',
    conditions,
    reward,
  })
  const entered = (lines: PromotionOrderLine[], rule: PromotionRule) => ({
    ...order(lines),
    codePromotionIds: [rule.id],
  })

  it('only applies a code once it is entered', () => {
    const rule = code({ kind: 'percent_off', bps: 1000, target: 'order' })
    const reasons: string[] = []
    const lines = [line(CROISSANT, 350)]
    expect(
      planPromotions([rule], order(lines), null, undefined, (_, r) => reasons.push(r)),
    ).toEqual([])
    expect(reasons).toEqual(['not_entered'])
    const [plan] = planPromotions([rule], entered(lines, rule), null)
    expect(plan?.discounts).toEqual([
      { lineId: null, kind: 'PERCENT', value: 1000, discountMinor: 35 },
    ])
  })

  it('takes a percentage off the target lines only', () => {
    const rule = code({ kind: 'percent_off', bps: 5000, target: { categoryIds: [PASTRY] } })
    const croissant = line(CROISSANT, 350, { categoryIds: [PASTRY] })
    const [plan] = planPromotions([rule], entered([line(ESPRESSO, 200), croissant], rule), null)
    expect(plan?.discounts).toEqual([
      { lineId: croissant.id, kind: 'PERCENT', value: 5000, discountMinor: 175 },
    ])
  })

  it('caps an amount off at the order', () => {
    const rule = code({ kind: 'amount_off', minor: 1000, target: 'order' })
    const [plan] = planPromotions([rule], entered([line(CROISSANT, 350)], rule), null)
    expect(plan?.discounts[0]?.discountMinor).toBe(350)
  })

  it('needs what the order must contain, not counting the reward', () => {
    const rule = code({ kind: 'free_item', variantId: ESPRESSO, quantity: 1 }, [
      {
        kind: 'contains',
        target: { itemIds: ['0193a000-0000-7000-8000-0000000001c1'] },
        quantity: 2,
      },
    ])
    const reasons: string[] = []
    const one = [line(CROISSANT, 350, { itemId: '0193a000-0000-7000-8000-0000000001c1' })]
    planPromotions([rule], entered(one, rule), null, undefined, (_, r) => reasons.push(r))
    expect(reasons).toEqual(['contains'])
    const two = [
      line(CROISSANT, 350, { itemId: '0193a000-0000-7000-8000-0000000001c1', quantity: 2 }),
    ]
    expect(planPromotions([rule], entered(two, rule), null)).toHaveLength(1)
  })

  it('says when there is nothing to discount', () => {
    const rule = code({ kind: 'percent_off', bps: 1000, target: { variantIds: [PASTRY] } })
    const reasons: string[] = []
    planPromotions([rule], entered([line(ESPRESSO, 200)], rule), null, undefined, (_, r) =>
      reasons.push(r),
    )
    expect(reasons).toEqual(['nothing_to_discount'])
  })
})

describe('schedules', () => {
  // Wednesday 2026-12-09, in New York (UTC−5).
  const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00-05:00`)
  const ny = 'America/New_York'

  it('applies inside the window on its days, in the store time zone', () => {
    const weekdays = { days: [1, 2, 3, 4, 5], from: '15:00', to: '17:00' }
    expect(inSchedule(weekdays, at('15:00'), ny)).toBe(true)
    expect(inSchedule(weekdays, at('16:59'), ny)).toBe(true)
    expect(inSchedule(weekdays, at('17:00'), ny)).toBe(false)
    expect(inSchedule(weekdays, at('14:59'), ny)).toBe(false)
    expect(inSchedule({ ...weekdays, days: [0, 6] }, at('15:30'), ny)).toBe(false)
    // 15:30 in New York is 20:30 UTC: outside the window there.
    expect(inSchedule(weekdays, at('15:30'), 'UTC')).toBe(false)
  })

  it('runs past midnight, counting as the day it started', () => {
    const fridayLate = { days: [5], from: '22:00', to: '02:00' }
    const fri = (hhmm: string) => new Date(`2026-12-11T${hhmm}:00-05:00`)
    const sat = (hhmm: string) => new Date(`2026-12-12T${hhmm}:00-05:00`)
    expect(inSchedule(fridayLate, fri('23:00'), ny)).toBe(true)
    expect(inSchedule(fridayLate, sat('01:30'), ny)).toBe(true)
    expect(inSchedule(fridayLate, sat('02:00'), ny)).toBe(false)
    expect(inSchedule(fridayLate, sat('23:00'), ny)).toBe(false)
    expect(inSchedule(fridayLate, fri('01:00'), ny)).toBe(false)
  })

  it('makes a promotion apply as the order is built, without a payment', () => {
    const happyHour: PromotionRule = {
      ...usdcEspresso,
      id: '0193a000-0000-7000-8000-00000000a0aa',
      name: 'Happy hour',
      conditions: [{ kind: 'schedule', from: '15:00', to: '17:00' }],
      reward: { kind: 'percent_off', bps: 2000, target: 'order' },
    }
    const o = { ...order([line(CROISSANT, 500)]), timezone: ny }
    const skips: string[] = []
    expect(planPromotions([happyHour], o, null, at('16:00'))).toHaveLength(1)
    expect(planPromotions([happyHour], o, null, at('18:00'), (_, r) => skips.push(r))).toEqual([])
    expect(skips).toEqual(['schedule'])
  })
})
