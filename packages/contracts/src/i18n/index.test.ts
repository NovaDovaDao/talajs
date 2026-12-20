import { describe, expect, it, vi } from 'vitest'
import {
  canonicalLocale,
  createTranslator,
  registeredShopLocales,
  registerShopLocale,
  type ShopLocalePack,
} from './index.js'

const es: ShopLocalePack = {
  locale: 'es',
  messages: {
    'bag.orderOnline': 'Pedir en línea',
    'bag.yourOrder': ({ count }, f) =>
      `Tu pedido, ${count} ${f.plural(count, { one: 'producto', other: 'productos' })}`,
    'day.today': 'Hoy',
    'day.at': ({ day, time }) => `${day} a las ${time}`,
  },
}
const esSV: ShopLocalePack = { locale: 'es-SV', messages: { 'bag.orderOnline': 'Pedí en línea' } }

describe('createTranslator', () => {
  it('is English with no packs and no locale', () => {
    const t = createTranslator(null)
    expect(t.locale).toBe('en')
    expect(t.t('bag.orderOnline')).toBe('Order online')
    expect(t.t('bag.yourOrder', { count: 1 })).toBe('Your order, 1 item')
    expect(t.t('bag.yourOrder', { count: 3 })).toBe('Your order, 3 items')
    expect(t.money(450, 'USD')).toBe('$4.50')
    expect(t.money(1500, 'JPY')).toBe('¥1,500')
    expect(t.plainMoney(1500, 'USD')).toBe('15')
    expect(t.plainMoney(350, 'USD')).toBe('3.50')
    expect(t.plainMoney(150000, 'USD')).toBe('1,500')
    expect(t.plainMoney(1500, 'JPY')).toBe('1,500')
  })

  it('uses a pack, with plurals, money and dates in its locale', () => {
    const t = createTranslator('es', { packs: [es] })
    expect(t.locale).toBe('es')
    expect(t.t('bag.orderOnline')).toBe('Pedir en línea')
    expect(t.t('bag.yourOrder', { count: 1 })).toBe('Tu pedido, 1 producto')
    expect(t.t('bag.yourOrder', { count: 2 })).toBe('Tu pedido, 2 productos')
    expect(t.money(450, 'USD').replace(/\s/g, ' ')).toBe('4,50 US$')
    expect(t.plainMoney(450, 'USD')).toBe('4,50')
    const now = new Date('2026-12-16T15:00:00Z')
    expect(t.when('2026-12-18T16:30:00Z', 'America/El_Salvador', now)).toBe(
      'viernes, 18 de diciembre a las 10:30',
    )
    expect(t.day('2026-12-16', 'America/El_Salvador', now)).toBe('Hoy')
  })

  it('falls back to English key by key, and says so once', () => {
    const onMissing = vi.fn()
    const t = createTranslator('es', { packs: [es], onMissing })
    expect(t.t('cart.continue')).toBe('Continue')
    t.t('cart.continue')
    expect(onMissing).toHaveBeenCalledTimes(1)
    expect(onMissing).toHaveBeenCalledWith('es', 'cart.continue')
  })

  it('layers a regional pack on its language, and falls back to the closest one', () => {
    const sv = createTranslator('es-sv', { packs: [es, esSV] })
    expect(sv.locale).toBe('es-SV')
    expect(sv.t('bag.orderOnline')).toBe('Pedí en línea')
    expect(sv.t('day.today')).toBe('Hoy')
    const mx = createTranslator('es-MX', { packs: [es, esSV] })
    expect(mx.locale).toBe('es')
    expect(mx.t('bag.orderOnline')).toBe('Pedir en línea')
    expect(createTranslator('ko', { packs: [es] }).locale).toBe('en')
    expect(createTranslator(['ko', 'es-AR'], { packs: [es] }).locale).toBe('es')
  })

  it('translates codes from the API, and returns null for unknown ones', () => {
    const t = createTranslator('en')
    expect(t.code('error.code.unknown', { code: 'SAVE10' })).toBe(
      "SAVE10 isn't a promo code here. Check the spelling.",
    )
    expect(t.code('closed.today')).toContain('for today')
    expect(t.code('nope')).toBeNull()
    expect(t.code(undefined)).toBeNull()
  })
})

describe('locales', () => {
  it('canonicalizes tags and rejects what isn’t one', () => {
    expect(canonicalLocale('es-sv')).toBe('es-SV')
    expect(canonicalLocale('not a tag')).toBeNull()
    expect(canonicalLocale('x'.repeat(40))).toBeNull()
    expect(canonicalLocale('')).toBeNull()
  })

  it('queues packs registered before anyone reads them, and announces each', () => {
    const seen = vi.fn()
    const g = globalThis as { addEventListener?: (type: string, fn: () => void) => void }
    g.addEventListener?.('tala-shop-locale', seen)
    registerShopLocale(es)
    expect(registeredShopLocales()).toContain(es)
    if (g.addEventListener) expect(seen).toHaveBeenCalled()
  })
})
