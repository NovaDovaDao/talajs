import { describe, expect, it } from 'vitest'
import { addLine, cartCount, cartTotal, choiceProblem, MAX_QUANTITY, setQuantity } from './cart'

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
    expect(choiceProblem(groups, {})).toBe('Choose a milk')
    expect(choiceProblem(groups, { milk: ['oat'], extras: ['a', 'b', 'c'] })).toBe(
      'Choose up to 2 from Extras',
    )
    expect(choiceProblem(groups, { milk: ['oat'] })).toBeNull()
  })
})
