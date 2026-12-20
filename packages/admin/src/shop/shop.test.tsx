import type { ShopMenu, ShopOrder } from '@talajs/contracts'
import { en, registerShopLocale, type ShopLocalePack } from '@talajs/contracts/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './element'
import { es } from './locales/es'

/** The <tala-shop> widget in its languages (docs/design/shop-i18n.md), against a fake API. */

const ID = (n: number) => `0190f5a0-0000-7000-8000-${String(n).padStart(12, '0')}`
const zone = 'America/El_Salvador'
const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
  new Date(Date.now() + 86_400_000),
)
const slot = `${tomorrow}T16:30:00.000Z`

function menuFixture(): ShopMenu {
  return {
    store: {
      id: ID(1),
      name: 'Centro',
      slug: 'main',
      currency: 'USD',
      timezone: zone,
      pricesIncludeTax: false,
    },
    business: { name: 'Café' },
    channel: { name: 'Café', theme: {}, logoUrl: null },
    accepting: true,
    message: null,
    messageCode: null,
    asap: true,
    prepMinutes: 15,
    slots: [],
    days: [{ date: tomorrow, slots: [slot] }],
    payments: [{ provider: 'fake', label: 'Wallet', hint: null }],
    tipPercents: [10],
    loyalty: null,
    accounts: false,
    categories: [
      { id: ID(10), name: 'Drinks' },
      { id: ID(11), name: 'Food' },
    ],
    modifierGroups: [
      {
        id: ID(20),
        name: 'Milk',
        minSelect: 1,
        maxSelect: 1,
        modifiers: [{ id: ID(21), name: 'Oat', priceDeltaMinor: 50 }],
      },
    ],
    items: [
      {
        id: ID(30),
        name: 'Latte',
        description: null,
        categoryIds: [ID(10)],
        modifierGroupIds: [ID(20)],
        image: null,
        variants: [
          { id: ID(31), name: '12oz', priceMinor: 450 },
          { id: ID(32), name: '16oz', priceMinor: 500 },
        ],
      },
      {
        id: ID(40),
        name: 'Croissant',
        description: null,
        categoryIds: [ID(11)],
        modifierGroupIds: [],
        image: null,
        variants: [{ id: ID(41), name: 'Regular', priceMinor: 300 }],
      },
    ],
  }
}

function orderFixture(): ShopOrder {
  return {
    id: ID(50),
    number: '42',
    statusToken: 'tok',
    statusUrl: 'https://shop.test/pay/order/tok',
    fulfillment: 'AWAITING_PAYMENT',
    store: { name: 'Centro', timezone: zone },
    business: { name: 'Café' },
    currency: 'USD',
    lines: [{ name: 'Croissant', quantity: 2, modifiers: [], totalMinor: 600 }],
    discounts: [],
    discountMinor: 0,
    taxMinor: 78,
    totalMinor: 678,
    pricesIncludeTax: false,
    tipMinor: 0,
    paidMinor: 0,
    balanceDueMinor: 678,
    pickupAt: slot,
    paymentDueAt: slot,
    paidAt: null,
    readyAt: null,
    contactName: 'Ada',
    locale: null,
    checkoutUrl: null,
    payments: [{ provider: 'fake', label: 'Wallet', hint: null }],
    tipPercents: [10],
    canceledReason: null,
    placedAt: new Date().toISOString(),
  }
}

let menu: ShopMenu
let placed: Record<string, unknown>[]
/** Answers for `POST /orders`: an order, or an API error body. */
let placeAnswer: () => Response

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  localStorage.clear()
  document.documentElement.lang = ''
  delete (globalThis as { talaShopLocales?: unknown }).talaShopLocales
  menu = menuFixture()
  placed = []
  placeAnswer = () => json(orderFixture(), 201)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname.replace('/tala/v1/shop', '')
      if (path === '/stores/main/menu') return json(menu)
      if (path === '/orders' && init?.method === 'POST') {
        placed.push(JSON.parse(String(init.body)))
        return placeAnswer()
      }
      if (path === '/orders/tok') return json(orderFixture())
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404)
    }),
  )
  vi.spyOn(window, 'open').mockReturnValue(null)
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(attrs: Record<string, string> = {}) {
  const el = document.createElement('tala-shop')
  el.setAttribute('key', 'pk_test')
  el.setAttribute('store', 'main')
  el.setAttribute('api', 'https://shop.test/tala')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.append(el)
  const root = el.shadowRoot as ShadowRoot
  const text = () => (root.querySelector('[data-mount]')?.textContent ?? '').replace(/\s+/g, ' ')
  const button = (label: string | RegExp) => {
    const all = [...root.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a')]
    const found = all.find((b) => {
      const name = `${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`.trim()
      return typeof label === 'string' ? name.includes(label) : label.test(name)
    })
    if (!found) throw new Error(`No button ${label} in: ${text()}`)
    return found
  }
  const click = async (label: string | RegExp) => {
    await vi.waitFor(() => button(label))
    button(label).click()
  }
  /** The floating bag, whatever its label says. */
  const openBag = async () => {
    await vi.waitFor(() => {
      if (!root.querySelector('button.bag')) throw new Error('no bag yet')
    })
    root.querySelector<HTMLButtonElement>('button.bag')?.click()
  }
  const see = (s: string | RegExp) =>
    vi.waitFor(() => {
      const t = text()
      if (typeof s === 'string' ? !t.includes(s) : !s.test(t)) throw new Error(`No ${s} in: ${t}`)
    })
  return { el, root, text, button, click, openBag, see }
}

/** The English strings that have no values: none may show once a full pack is active. */
const englishTexts = Object.values(en).filter(
  (m): m is string => typeof m === 'string' && m.length > 8,
)
const noEnglish = (text: string) => {
  const leaked = englishTexts.filter((s) => text.includes(s))
  expect(leaked, text).toEqual([])
}

/** The bag's label with two things in it, from the last walk. */
let bagLabel: string | null = null

/** Through every screen: menu, options, bag, details, status. */
async function walk(
  shop: ReturnType<typeof mount>,
  t: (english: string, spanish: string) => string,
) {
  await shop.click(t('Order online', 'Pedir en línea'))
  await shop.see(t('All', 'Todo'))
  const screens: string[] = [shop.text()]
  await shop.click('Latte')
  await shop.see(t('Size', 'Tamaño'))
  shop.button(t('Add ·', 'Agregar ·')).click()
  await shop.see(t('Choose a milk', 'Elige: Milk'))
  screens.push(shop.text())
  shop.root.querySelector<HTMLInputElement>(`input[name="${ID(20)}"]`)?.click()
  await vi.waitFor(() => expect(shop.text()).not.toContain(t('Choose a milk', 'Elige: Milk')))
  shop.button(t('Add ·', 'Agregar ·')).click()
  await shop.click('Croissant')
  await shop.click(t('View order', 'Ver pedido'))
  await shop.see(t('Subtotal', 'Subtotal'))
  screens.push(shop.text())
  bagLabel = shop.root.querySelector('button.bag')?.getAttribute('aria-label') ?? null
  await shop.click(t('Continue', 'Continuar'))
  await shop.see(t('Pickup', 'Recoger'))
  screens.push(shop.text())
  const email = shop.root.querySelector<HTMLInputElement>('input[type="email"]')
  if (!email) throw new Error('no email field')
  email.value = 'ada@example.com'
  email.dispatchEvent(new Event('input', { bubbles: true }))
  await shop.click(t('Continue to payment', 'Continuar al pago'))
  await shop.see(t('Pay to confirm your order', 'Paga para confirmar tu pedido'))
  screens.push(shop.text())
  return screens
}

describe('<tala-shop> languages', () => {
  it('is English with no packs and no lang', async () => {
    const shop = mount()
    const screens = await walk(shop, (english) => english)
    expect(screens[0]).toContain('from $4.50')
    expect(screens[2]).toContain('Tax is added at checkout.')
    expect(screens[3]).toContain('Tomorrow')
    expect(screens[4]).toContain('Pay $6.78 with Wallet')
    expect(screens[4]).toContain('2 × Croissant')
    expect(bagLabel).toBe('Your order, 2 items')
    expect(placed[0]).not.toHaveProperty('locale')
  })

  it('switches every screen with a pack, dates, money and plurals included', async () => {
    registerShopLocale(es)
    const shop = mount({ lang: 'es' })
    const screens = await walk(shop, (_, spanish) => spanish)
    for (const s of screens) noEnglish(s)
    expect(screens[0]).toMatch(/desde 4,50\sUS\$/)
    expect(screens[3]).toContain('Mañana')
    // Another day: "Recoger el viernes, 18 de diciembre a las 10:30".
    expect(screens[4]).toMatch(/Recoger el \S+, \d+ de \S+ a las/)
    expect(screens[4]).toMatch(/Pagar 6,78\sUS\$ con Wallet/)
    expect(bagLabel).toBe('Tu pedido, 2 productos')
    expect(placed[0]).toMatchObject({ locale: 'es' })
  })

  it('falls back to English key by key from a partial pack', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerShopLocale({ locale: 'fr', messages: { 'menu.all': 'Tout' } })
    const shop = mount({ lang: 'fr' })
    await shop.click('Order online')
    await shop.see('Tout')
    // No French for "from": English words, French money.
    expect(shop.text()).toMatch(/from 4,50/)
    expect(shop.text()).not.toContain('menu.')
    // Development builds say which messages are missing.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"menu.from"'))
  })

  it('uses es for es-SV, a regional pack over it, and English for an unknown language', async () => {
    const sv: ShopLocalePack = { locale: 'es-SV', messages: { 'menu.all': 'Todito' } }
    registerShopLocale(es)
    registerShopLocale(sv)
    const salvador = mount({ lang: 'es-sv' })
    await salvador.click('Pedir en línea')
    await salvador.see('Todito')
    await salvador.see('desde')
    document.body.innerHTML = ''

    const mexico = mount({ lang: 'es-MX' })
    await mexico.click('Pedir en línea')
    await mexico.see('Todo')
    document.body.innerHTML = ''

    const korean = mount({ lang: 'ko' })
    await korean.click('Order online')
    await korean.see('All')
  })

  it('follows <html lang> without a lang attribute, and not the browser', async () => {
    registerShopLocale(es)
    document.documentElement.lang = 'es'
    const shop = mount()
    await shop.click('Pedir en línea')
    await shop.see('Todo')
    document.documentElement.lang = 'en'
    await shop.see('All')
  })

  it('applies a pack registered after shop.js loaded', async () => {
    const shop = mount({ lang: 'es' })
    await shop.click('Order online')
    await shop.see('All')
    // The element's own way to add one, as a page script would after the widget.
    ;(customElements.get('tala-shop') as unknown as { register(p: ShopLocalePack): void }).register(
      es,
    )
    await shop.see('Todo')
  })

  it('keeps the bag when lang changes', async () => {
    registerShopLocale(es)
    const shop = mount()
    await shop.click('Order online')
    await shop.click('Croissant')
    await shop.click('Croissant')
    await shop.see('View order · 2 · $6.00')
    shop.el.setAttribute('lang', 'es')
    await shop.see(/Ver pedido · 2 · 6,00\sUS\$/)
    shop.el.removeAttribute('lang')
    await shop.see('View order · 2 · $6.00')
  })

  it('translates API errors by their message code', async () => {
    registerShopLocale(es)
    placeAnswer = () =>
      json(
        {
          error: {
            code: 'validation_error',
            message: 'That pickup time is no longer available. Choose another one.',
            messageCode: 'error.slotGone',
            details: { path: ['pickupAt'] },
          },
        },
        422,
      )
    const shop = mount({ lang: 'es' })
    await shop.click('Pedir en línea')
    await shop.click('Croissant')
    await shop.click('Ver pedido')
    await shop.click('Continuar')
    const email = shop.root.querySelector<HTMLInputElement>('input[type="email"]')
    if (!email) throw new Error('no email field')
    email.value = 'ada@example.com'
    email.dispatchEvent(new Event('input', { bubbles: true }))
    await shop.click('Continuar al pago')
    await shop.see('Esa hora ya no está disponible. Elige otra.')
    expect(shop.text()).toContain('Ver los horarios otra vez')

    // Closed: the menu's reason, by its code.
    document.body.innerHTML = ''
    menu = { ...menuFixture(), accepting: false, message: 'English', messageCode: 'closed.today' }
    const closed = mount({ lang: 'es' })
    await closed.openBag()
    await closed.see('Ya no recibimos pedidos en línea por hoy. Intenta mañana.')
  })
})
