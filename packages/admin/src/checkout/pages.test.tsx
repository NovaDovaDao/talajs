import type { CheckoutView, ShopOrder } from '@talajs/contracts'
import { registerShopLocale } from '@talajs/contracts/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { es } from '../shop/locales/es'
import { pageLanguages } from './i18n'
import { OrderStatus } from './order'
import type { CheckoutApi } from './page'
import { Pay } from './pay'

/** The checkout and order status pages follow the order's language (docs/design/shop-i18n.md). */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const order = (locale: string | null): ShopOrder => ({
  id: '0190f5a0-0000-7000-8000-000000000050',
  number: '42',
  statusToken: 'tok',
  statusUrl: 'https://shop.test/pay/order/tok',
  fulfillment: 'READY',
  store: { name: 'Centro', timezone: 'UTC' },
  business: { name: 'Café' },
  currency: 'USD',
  lines: [{ name: 'Croissant', quantity: 2, modifiers: [], totalMinor: 600 }],
  discounts: [],
  discountMinor: 0,
  taxMinor: 0,
  totalMinor: 600,
  pricesIncludeTax: true,
  tipMinor: 0,
  paidMinor: 600,
  balanceDueMinor: 0,
  pickupAt: null,
  paymentDueAt: new Date().toISOString(),
  paidAt: new Date().toISOString(),
  readyAt: new Date().toISOString(),
  contactName: null,
  locale,
  theme: null,
  checkoutUrl: null,
  payments: [],
  tipPercents: [],
  canceledReason: null,
  placedAt: new Date().toISOString(),
})

const checkout = (locale: string | null) =>
  ({
    status: 'SUCCESS',
    businessName: 'Café',
    totalMinor: 678,
    currency: 'USD',
    locale,
    data: null,
  }) as unknown as CheckoutView

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  delete (globalThis as { talaShopLocales?: unknown }).talaShopLocales
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const api = (body: unknown): CheckoutApi => ({
  get: async <T,>() => body as T,
  post: async <T,>() => body as T,
})
const render = (node: React.ReactNode) =>
  act(() =>
    root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>),
  )
const see = (text: string | RegExp) =>
  vi.waitFor(() => {
    const t = (host.textContent ?? '').replace(/\s+/g, ' ')
    if (typeof text === 'string' ? !t.includes(text) : !text.test(t)) {
      throw new Error(`No ${text} in: ${t}`)
    }
  })

describe('the order status page', () => {
  it("is in the order's language, then English", async () => {
    registerShopLocale(es)
    await render(<OrderStatus token="tok" api={api(order('es-SV'))} />)
    await see('Listo para recoger')
    await see('Pasa al mostrador de Centro.')
    await see(/6,00\sUS\$/)
    expect(document.documentElement.lang).toBe('es')

    await act(() => root.unmount())
    root = createRoot(host)
    await render(<OrderStatus token="tok" api={api(order(null))} />)
    // No order language and an English browser: English.
    if (navigator.languages.every((l) => !l.startsWith('es'))) await see('Ready for pickup')
  })
})

describe('the checkout page', () => {
  it("is in the order's language, with no pack falling back to English", async () => {
    registerShopLocale(es)
    await render(<Pay token="t" api={api(checkout('es'))} />)
    await see(/Pagaste 6,78\sUS\$/)
    await see('¡Gracias!')

    await act(() => root.unmount())
    delete (globalThis as { talaShopLocales?: unknown }).talaShopLocales
    root = createRoot(host)
    await render(<Pay token="t" api={api(checkout('es'))} />)
    await see('Paid $6.78')
  })
})

describe("the pages' theme", () => {
  it("wear the order's channel colors under the site's own tokens", async () => {
    await render(
      <OrderStatus
        token="tok"
        api={api({ ...order(null), theme: { accent: '#6b3e26', radius: 2 } })}
      />,
    )
    await see('Ready for pickup')
    const css = getComputedStyle(document.documentElement)
    expect(css.getPropertyValue('--tala-channel-accent')).toBe('#6b3e26')
    expect(css.getPropertyValue('--tala-channel-radius')).toBe('2px')
  })
})

describe('pageLanguages', () => {
  it('tries the order, then ?lang=, then the browser', () => {
    expect(pageLanguages('es-SV', '?lang=fr', ['de', 'en'])).toEqual(['es-SV', 'fr', 'de', 'en'])
    expect(pageLanguages(null, '', ['pt-BR'])).toEqual([null, null, 'pt-BR'])
  })
})
