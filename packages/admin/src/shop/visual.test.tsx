import type { ShopMenu } from '@talajs/contracts'
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import './element'
import { menuFixture, orderFixture } from './test-fixtures'

/**
 * Visual regression snapshots of the widget, in the default theme and a custom one (dark, square
 * corners, hairlines instead of shadows, a display face, plain prices). References are Linux
 * renders made on CI's runner by the Visual references workflow (.github/workflows). Elsewhere
 * these are skipped: fonts render differently on each system.
 */

const NOW = new Date('2026-06-10T15:00:00Z')
const SLOT = '2026-06-11T16:30:00.000Z'

const LOGO =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#d9c7a3"/><path d="M2 8V2h6" stroke="#2a211b" fill="none"/></svg>',
  )

function menu(overrides: Partial<ShopMenu> = {}): ShopMenu {
  const m = menuFixture()
  return {
    ...m,
    days: [{ date: '2026-06-11', slots: [SLOT] }],
    items: m.items.map((i, n) => ({
      ...i,
      description: n === 0 ? 'Double shot, steamed milk.' : null,
    })),
    ...overrides,
  }
}

/** The custom theme: what a site with its own design system sets on the element. */
const CUSTOM = [
  '--tala-accent: #e8dcc4',
  '--tala-accent-text: #1b1612',
  '--tala-surface: #1b1612',
  '--tala-surface-2: #2a231d',
  '--tala-text: #efe6d6',
  '--tala-muted: #b3a68f',
  '--tala-border: #4a3f35',
  '--tala-notice-bg: #3a2a1a',
  '--tala-notice-text: #f2c98a',
  '--tala-radius: 2px',
  '--tala-radius-pill: 2px',
  '--tala-shadow: none',
  '--tala-shadow-bag: none',
  '--tala-font-display: Georgia, serif',
  '--tala-title-transform: lowercase',
  '--tala-title-weight: 400',
  '--tala-title-tracking: 0.02em',
].join(';')

const themes = [
  { name: 'default', style: '', attrs: {} as Record<string, string>, logo: null },
  { name: 'custom', style: CUSTOM, attrs: { prices: 'plain' }, logo: LOGO },
] as const

let current: ShopMenu
let order = orderFixture()

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  await page.viewport(1000, 820)
  localStorage.clear()
  order = { ...orderFixture(), pickupAt: SLOT, paymentDueAt: SLOT, placedAt: NOW.toISOString() }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname.replace('/tala/v1/shop', '')
      const body = path === '/stores/main/menu' ? current : path === '/orders/tok' ? order : null
      return new Response(JSON.stringify(body ?? { error: { code: 'not_found', message: '' } }), {
        status: body ? 200 : 404,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
})
afterEach(async () => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await page.viewport(414, 896)
})

async function mount(theme: (typeof themes)[number], saved?: object) {
  if (saved) localStorage.setItem('tala-shop:pk_test:main', JSON.stringify(saved))
  const el = document.createElement('tala-shop')
  for (const [k, v] of Object.entries({
    key: 'pk_test',
    store: 'main',
    api: 'https://shop.test/tala',
    ...theme.attrs,
  }))
    el.setAttribute(k, v)
  if (theme.style) el.setAttribute('style', theme.style)
  document.body.append(el)
  const root = el.shadowRoot as ShadowRoot
  const find = (selector: string) =>
    vi.waitFor(() => {
      const found = root.querySelector<HTMLElement>(selector)
      if (!found) throw new Error(`no ${selector}`)
      return found
    })
  const text = () => root.querySelector('[data-mount]')?.textContent ?? ''
  const see = (s: string) =>
    vi.waitFor(() => {
      if (!text().includes(s)) throw new Error(`no ${s} in ${text()}`)
    })
  return { root, find, see }
}

const snap = (el: Element, name: string) =>
  expect
    .element(page.elementLocator(el))
    .toMatchScreenshot(name, { comparatorOptions: { allowedMismatchedPixelRatio: 0.01 } })

describe.runIf(inject('visual'))('<tala-shop> looks', () => {
  for (const theme of themes) {
    describe(theme.name, () => {
      beforeEach(() => {
        current = menu({ channel: { ...menu().channel, title: 'Café', logoUrl: theme.logo } })
      })

      it('the bag and the menu', async () => {
        const shop = await mount(theme, { cart: [] })
        const bag = await shop.find('.bag')
        bag.click()
        await shop.see('Latte')
        await snap(await shop.find('.bag'), `${theme.name}-bag`)
        await snap(await shop.find('.panel'), `${theme.name}-menu`)
      })

      it('an item sheet', async () => {
        const shop = await mount(theme)
        ;(await shop.find('.bag')).click()
        await shop.see('Latte')
        ;(await shop.find('[part="item"]')).click()
        await shop.see('Size')
        await snap(await shop.find('.panel'), `${theme.name}-item`)
      })

      it('the notice', async () => {
        current = { ...current, accepting: false, message: 'Closed', messageCode: 'closed.today' }
        const shop = await mount(theme)
        ;(await shop.find('.bag')).click()
        await shop.see('Try again tomorrow')
        await snap(await shop.find('.panel'), `${theme.name}-notice`)
      })

      it('the status', async () => {
        const shop = await mount(theme, { orderToken: 'tok' })
        ;(await shop.find('.bag')).click()
        await shop.see('Pay to confirm')
        await snap(await shop.find('.panel'), `${theme.name}-status`)
      })
    })
  }
})
