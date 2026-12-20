import type { ShopMenu } from '@talajs/contracts'
import { en, registerShopLocale, type ShopLocalePack } from '@talajs/contracts/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import './element'
import { es } from './locales/es'
import { ID, menuFixture, orderFixture } from './test-fixtures'

/** The <tala-shop> widget in its languages (docs/design/shop-i18n.md), against a fake API. */

type Item = ShopMenu['items'][number]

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

describe('<tala-shop> theming', () => {
  // A desktop window: on a phone the panel fills the screen, square and borderless.
  beforeEach(() => page.viewport(1200, 900))
  afterEach(() => page.viewport(414, 896))
  const part = (shop: ReturnType<typeof mount>, name: string) =>
    shop.root.querySelector<HTMLElement>(`[part~="${name}"]`)

  it('names its parts, and shows the title the menu gives', async () => {
    menu = { ...menuFixture(), channel: { ...menuFixture().channel, title: 'ceui.cafe' } }
    const shop = mount()
    await shop.openBag()
    await shop.see('Latte')
    expect(part(shop, 'title')?.textContent).toBe('ceui.cafe')
    for (const name of [
      'bag',
      'panel',
      'header',
      'close',
      'category',
      'item',
      'item-name',
      'price',
    ]) {
      expect(part(shop, name), name).not.toBeNull()
    }
    await shop.click('Croissant')
    await shop.click('View order')
    expect(part(shop, 'button-primary')?.getAttribute('part')).toBe('button button-primary')
  })

  it('shows plain menu prices with prices="plain", and keeps the currency on totals', async () => {
    const shop = mount({ prices: 'plain' })
    await shop.openBag()
    await shop.see('from 4.50')
    const prices = [...shop.root.querySelectorAll('.items [part="price"]')].map(
      (p) => p.textContent,
    )
    expect(prices).toEqual(['from 4.50', '3'])
    // Only the number is in tabular figures, never the phrase.
    expect(shop.root.querySelector('.items [part="price"] .num')?.textContent).toBe('4.50')
    await shop.click('Croissant')
    await shop.see('View order · 1 · $3.00')
  })

  it('leaves out picture boxes unless some items have pictures', async () => {
    const shop = mount()
    await shop.openBag()
    await shop.see('Latte')
    expect(shop.root.querySelectorAll('[part="item-image"]')).toHaveLength(0)
    document.body.innerHTML = ''

    const fixture = menuFixture()
    const [latte, croissant] = fixture.items as [Item, Item]
    menu = {
      ...fixture,
      items: [{ ...latte, image: { url: 'https://shop.test/l.png', alt: null } }, croissant],
    }
    const pictured = mount()
    await pictured.openBag()
    await pictured.see('Latte')
    expect(pictured.root.querySelectorAll('img[part="item-image"]')).toHaveLength(1)
    expect(pictured.root.querySelectorAll('.placeholder[part="item-image"]')).toHaveLength(1)
  })

  it('shows the logo whole, or filling the circle when the channel says so', async () => {
    const logoUrl = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'
    menu = { ...menuFixture(), channel: { ...menuFixture().channel, logoUrl } }
    const shop = mount()
    await shop.openBag()
    await vi.waitFor(() => expect(part(shop, 'bag-logo')).not.toBeNull())
    expect(part(shop, 'bag')?.className).toContain('logo-contain')
    expect(getComputedStyle(part(shop, 'bag-logo') as HTMLElement).objectFit).toBe('contain')
    document.body.innerHTML = ''

    menu = {
      ...menuFixture(),
      channel: { ...menuFixture().channel, logoUrl, theme: { logoShape: 'circle' } },
    }
    const circle = mount()
    await circle.openBag()
    await vi.waitFor(() => expect(part(circle, 'bag-logo')).not.toBeNull())
    expect(getComputedStyle(part(circle, 'bag-logo') as HTMLElement).objectFit).toBe('cover')
  })

  it("takes the page's tokens: square corners, no shadows, its own notice colors", async () => {
    menu = { ...menuFixture(), accepting: false, message: 'Closed', messageCode: 'closed.today' }
    const shop = mount()
    shop.el.setAttribute(
      'style',
      '--tala-radius: 2px; --tala-radius-pill: 3px; --tala-shadow: none; --tala-shadow-bag: none;' +
        ' --tala-notice-bg: rgb(1, 2, 3); --tala-border: rgb(4, 5, 6); --tala-title-transform: lowercase',
    )
    await shop.openBag()
    await shop.see('Latte')
    const style = (name: string) => getComputedStyle(part(shop, name) as HTMLElement)
    expect(style('panel').borderTopLeftRadius).toBe('2px')
    expect(style('panel').boxShadow).toBe('none')
    expect(style('panel').borderTopColor).toBe('rgb(4, 5, 6)')
    expect(style('bag').boxShadow).toBe('none')
    expect(style('bag').borderTopLeftRadius).toBe('3px')
    expect(style('category').borderTopLeftRadius).toBe('3px')
    expect(style('notice').backgroundColor).toBe('rgb(1, 2, 3)')
    expect(parseFloat(style('notice').borderTopLeftRadius)).toBeLessThanOrEqual(2)
    expect(style('title').textTransform).toBe('lowercase')
  })

  it('sizes the panel to its content', async () => {
    const shop = mount()
    await shop.openBag()
    await shop.see('Latte')
    expect((part(shop, 'panel') as HTMLElement).getBoundingClientRect().height).toBeLessThan(400)
  })
})
