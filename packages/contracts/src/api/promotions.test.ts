import { describe, expect, it } from 'vitest'
import { CreatePromotion } from './promotions.js'

const reward = { kind: 'percent_off', bps: 1000 }

describe('CreatePromotion', () => {
  it('takes a code in capitals, without a payment condition', () => {
    const p = CreatePromotion.parse({
      name: 'Welcome',
      trigger: 'CODE',
      code: ' welcome10 ',
      reward,
    })
    expect(p.code).toBe('WELCOME10')
    expect(p.reward).toEqual({ kind: 'percent_off', bps: 1000, target: 'order' })
  })

  it('needs a payment condition for an automatic promotion, and none for a code', () => {
    expect(CreatePromotion.safeParse({ name: 'x', reward }).success).toBe(false)
    const payment = { kind: 'payment', method: 'CRYPTO', provider: 'usdc-base' }
    expect(
      CreatePromotion.safeParse({
        name: 'x',
        trigger: 'CODE',
        code: 'ABC',
        conditions: [payment],
        reward,
      }).success,
    ).toBe(false)
    expect(CreatePromotion.safeParse({ name: 'x', trigger: 'CODE', reward }).success).toBe(false)
  })

  it('refuses codes with spaces and empty targets', () => {
    expect(
      CreatePromotion.safeParse({ name: 'x', trigger: 'CODE', code: 'TWO WORDS', reward }).success,
    ).toBe(false)
    expect(
      CreatePromotion.safeParse({
        name: 'x',
        trigger: 'CODE',
        code: 'ABC',
        reward: { kind: 'percent_off', bps: 1000, target: {} },
      }).success,
    ).toBe(false)
  })
})
