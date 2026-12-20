import type { CheckoutView, ShopOrder } from '@talajs/contracts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import '../index.css'
import './theme.css'
import { OrderStatus } from './order'
import type { CheckoutApi } from './page'
import { Pay } from './pay'

/**
 * Visual regression snapshots of the checkout and order pages, in the admin's look and in a
 * site's tokens (see src/shop/visual.test.tsx for how references are made).
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date('2026-06-10T15:00:00Z')
const SLOT = '2026-06-11T16:30:00.000Z'

const order: ShopOrder = {
  id: '0190f5a0-0000-7000-8000-000000000050',
  number: '42',
  statusToken: 'tok',
  statusUrl: 'https://shop.test/pay/order/tok',
  fulfillment: 'AWAITING_PAYMENT',
  store: { name: 'Centro', timezone: 'America/El_Salvador' },
  business: { name: 'Café' },
  currency: 'USD',
  lines: [
    { name: 'Latte', quantity: 1, modifiers: ['16oz', 'Oat'], totalMinor: 550 },
    { name: 'Croissant', quantity: 2, modifiers: [], totalMinor: 600 },
  ],
  discounts: [],
  discountMinor: 0,
  taxMinor: 150,
  totalMinor: 1300,
  pricesIncludeTax: false,
  tipMinor: 0,
  paidMinor: 0,
  balanceDueMinor: 1300,
  pickupAt: SLOT,
  paymentDueAt: SLOT,
  paidAt: null,
  readyAt: null,
  contactName: 'Ada',
  locale: null,
  theme: null,
  checkoutUrl: null,
  payments: [{ provider: 'fake', label: 'Wallet', hint: null }],
  tipPercents: [],
  canceledReason: null,
  placedAt: NOW.toISOString(),
}

const checkout: CheckoutView = {
  businessName: 'Café',
  provider: 'mock',
  method: 'CRYPTO',
  status: 'PENDING',
  totalMinor: 1300,
  currency: 'USD',
  expiresAt: null,
  locale: null,
  theme: null,
  data: { mock: true },
}

const CUSTOM: Record<string, string> = {
  '--tala-accent': '#e8dcc4',
  '--tala-accent-text': '#1b1612',
  '--tala-surface': '#1b1612',
  '--tala-surface-2': '#2a231d',
  '--tala-text': '#efe6d6',
  '--tala-muted': '#b3a68f',
  '--tala-border': '#4a3f35',
  '--tala-radius': '2px',
  '--tala-font-display': 'Georgia, serif',
  '--tala-title-transform': 'lowercase',
}

let root: Root
let host: HTMLDivElement
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  await page.viewport(600, 900)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  host.remove()
  for (const name of Object.keys(CUSTOM)) document.documentElement.style.removeProperty(name)
  vi.useRealTimers()
  await page.viewport(414, 896)
})

const api = (body: unknown): CheckoutApi => ({
  get: async <T,>() => body as T,
  post: async <T,>() => body as T,
})

async function shot(node: React.ReactNode, ready: string, name: string) {
  await act(() =>
    root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>),
  )
  await vi.waitFor(() => {
    if (!host.textContent?.includes(ready)) throw new Error(`no ${ready} in ${host.textContent}`)
  })
  const card = host.querySelector('[data-slot="card"]')
  if (!card) throw new Error('no card')
  await expect
    .element(page.elementLocator(card))
    .toMatchScreenshot(name, { comparatorOptions: { allowedMismatchedPixelRatio: 0.01 } })
}

describe.runIf(inject('visual'))('the checkout pages look', () => {
  for (const theme of ['default', 'custom'] as const) {
    describe(theme, () => {
      beforeEach(() => {
        if (theme === 'custom') {
          for (const [k, v] of Object.entries(CUSTOM))
            document.documentElement.style.setProperty(k, v)
        }
      })

      it('checkout', async () => {
        await shot(<Pay token="t" api={api(checkout)} />, '$13.00', `${theme}-checkout`)
      })

      it('the order status page', async () => {
        await shot(
          <OrderStatus token="tok" api={api(order)} />,
          'Croissant',
          `${theme}-status-page`,
        )
      })
    })
  }
})
