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

  it('takes an automatic promotion with or without a payment condition, a code without', () => {
    expect(CreatePromotion.safeParse({ name: 'x', reward }).success).toBe(true)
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

  it('takes one schedule, with different start and end times', () => {
    const schedule = { kind: 'schedule', days: [1, 2, 3, 4, 5], from: '15:00', to: '17:00' }
    expect(CreatePromotion.safeParse({ name: 'x', conditions: [schedule], reward }).success).toBe(
      true,
    )
    const bad = (conditions: unknown[]) =>
      CreatePromotion.safeParse({ name: 'x', conditions, reward }).success
    expect(bad([{ ...schedule, to: '15:00' }])).toBe(false)
    expect(bad([{ ...schedule, from: '25:00' }])).toBe(false)
    expect(bad([schedule, schedule])).toBe(false)
  })
})
