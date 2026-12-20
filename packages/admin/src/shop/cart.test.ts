import { createTranslator } from '@talajs/contracts/i18n'
import { describe, expect, it } from 'vitest'
import {
  addLine,
  cartCount,
  cartTotal,
  choiceProblem,
  MAX_QUANTITY,
  pointsWorth,
  reorderLines,
  setQuantity,
  tipFor,
} from './cart'

const en = createTranslator('en')

const latte = {
  itemId: 'i1',
  variantId: 'v1',
  name: 'Latte',
  variantName: '12oz',
  modifierIds: ['oat', 'double'],
  modifierNames: ['Oat', 'Double'],
  unitMinor: 625,
  quantity: 1,
}

describe('the cart', () => {
  it('merges the same item with the same choices, in any order', () => {
    let cart = addLine([], latte)
    cart = addLine(cart, { ...latte, modifierIds: ['double', 'oat'], quantity: 2 })
    cart = addLine(cart, { ...latte, modifierIds: ['oat'], unitMinor: 525 })
    expect(cart.map((l) => l.quantity)).toEqual([3, 1])
    expect(cartCount(cart)).toBe(4)
    expect(cartTotal(cart)).toBe(3 * 625 + 525)
  })

  it('caps quantities, and removes a line set to zero', () => {
    const cart = addLine([], { ...latte, quantity: 99 })
    expect(cart[0]?.quantity).toBe(MAX_QUANTITY)
    const key = cart[0]?.key ?? ''
    expect(setQuantity(cart, key, 3)[0]?.quantity).toBe(3)
    expect(setQuantity(cart, key, 0)).toEqual([])
  })

  it('says which choice is missing', () => {
    const groups = [
      { id: 'milk', name: 'Milk', minSelect: 1, maxSelect: 1 },
      { id: 'extras', name: 'Extras', minSelect: 0, maxSelect: 2 },
    ]
    expect(choiceProblem(groups, {}, en)).toBe('Choose a milk')
    expect(choiceProblem(groups, { milk: ['oat'], extras: ['a', 'b', 'c'] }, en)).toBe(
      'Choose up to 2 from Extras',
    )
    expect(choiceProblem(groups, { milk: ['oat'] }, en)).toBeNull()
  })
})

describe('ordering again', () => {
  const menu = {
    items: [
      {
        id: 'i1',
        name: 'Latte',
        modifierGroupIds: ['milk'],
        variants: [
          { id: 'v1', name: '12oz', priceMinor: 450 },
          { id: 'v2', name: '16oz', priceMinor: 525 },
        ],
      },
    ],
    modifierGroups: [{ id: 'milk', modifiers: [{ id: 'oat', name: 'Oat', priceDeltaMinor: 75 }] }],
  }

  it("takes today's prices, and skips what isn't offered any more", () => {
    const { lines, skipped } = reorderLines(menu, [
      { name: 'Latte (16oz)', variantId: 'v2', quantity: 2, modifierIds: ['oat'] },
      { name: 'Croissant', variantId: 'gone', quantity: 1, modifierIds: [] },
      { name: 'Latte (12oz)', variantId: 'v1', quantity: 1, modifierIds: ['soy'] },
    ])
    expect(lines).toEqual([
      {
        itemId: 'i1',
        variantId: 'v2',
        name: 'Latte',
        variantName: '16oz',
        modifierIds: ['oat'],
        modifierNames: ['Oat'],
        unitMinor: 600,
        quantity: 2,
      },
    ])
    expect(skipped).toEqual(['Croissant', 'Latte (12oz)'])
  })
})

describe('tips and points', () => {
  it('round tips to the minor unit', () => {
    expect(tipFor(758, 15)).toBe(114)
    expect(tipFor(0, 20)).toBe(0)
  })

  it('value points at the redemption rate', () => {
    expect(pointsWorth(640, 200, 'USD')).toBe(320)
    expect(pointsWorth(640, 200, 'JPY')).toBe(3)
    expect(pointsWorth(-5, 200, 'USD')).toBe(0)
  })
})
