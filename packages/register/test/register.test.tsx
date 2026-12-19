import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Toaster } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { type DisplayChannel, type DisplayState, Register } from '../src'
import { fakeData } from './fake-data'
import './setup.css'

const PHONE = [390, 844] as const
const TABLET = [1280, 800] as const

let root: Root | null = null
let host: HTMLElement | null = null

async function mount(
  [width, height]: readonly [number, number],
  opts?: Parameters<typeof fakeData>[1],
  display?: DisplayChannel,
) {
  await page.viewport(width, height)
  const fake = fakeData(undefined, opts)
  host = document.createElement('div')
  host.style.height = '100svh'
  document.body.style.margin = '0'
  document.body.appendChild(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <Register data={fake.data} title="Main" display={display ?? null} />
        <Toaster />
      </QueryClientProvider>,
    )
  })
  await vi.waitFor(() => expect(tile('Croissant')).toBeTruthy())
  return fake
}

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
})

const tile = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-item]')].find(
    (b) => b.querySelector('span')?.textContent === name,
  ) as HTMLButtonElement
const byText = (selector: string, text: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((e) =>
    typeof text === 'string' ? e.textContent?.trim() === text : text.test(e.textContent ?? ''),
  )
const button = (text: string | RegExp) => byText('button', text) as HTMLButtonElement
const labelled = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`) as HTMLElement
/** The total shown in the bar (phones) or the cart column (tablets). */
const total = () => document.querySelector<HTMLElement>('[data-total]') as HTMLElement
const onScreen = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return (
    r.width > 0 &&
    r.top >= 0 &&
    r.bottom <= window.innerHeight &&
    r.left >= 0 &&
    r.right <= window.innerWidth
  )
}
const count = () => {
  const bar = byText('span', /^\d+ items?$/)
  if (bar) return Number(bar.textContent?.split(' ')[0])
  return document.querySelectorAll('aside li').length
}

function pointer(el: Element, type: string, x: number, y: number) {
  el.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      pointerId: 7,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
    }),
  )
}

describe('layout', () => {
  for (const size of [PHONE, TABLET]) {
    it(`keeps the total in view at ${size[0]}×${size[1]}, even with the items scrolled`, async () => {
      await mount(size)
      await userEvent.click(tile('Croissant'))
      await userEvent.click(tile('Brownie'))
      await vi.waitFor(() => expect(total().textContent).toBe('$6.60'))
      expect(onScreen(total())).toBe(true)
      expect(onScreen(button(/^Charge/))).toBe(true)

      const items = document.querySelector('[data-scroll="items"]') as HTMLElement
      expect(items.scrollHeight).toBeGreaterThan(items.clientHeight) // the grid does scroll
      items.scrollTop = items.scrollHeight
      await new Promise((r) => requestAnimationFrame(r))
      expect(onScreen(total())).toBe(true)
      expect(document.scrollingElement?.scrollTop ?? 0).toBe(0) // the page itself never moves
    })
  }

  it('puts every register control at 44px or more on a phone', async () => {
    await mount(PHONE)
    await userEvent.click(tile('Croissant'))
    const small = [...document.querySelectorAll<HTMLElement>('button, input')]
      .filter((el) => el.getClientRects().length > 0)
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.height < 44 || r.width < 44
      })
      .map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim())
    expect(small).toEqual([])
  })
})

describe('deliberate taps', () => {
  it('adds on a tap, never on a scroll or a long press that starts on a tile', async () => {
    await mount(PHONE)
    const t = tile('Croissant')
    const { left, top } = t.getBoundingClientRect()
    const x = left + 20
    const y = top + 20

    // A scroll: the finger moves well past the slop.
    pointer(t, 'pointerdown', x, y)
    pointer(t, 'pointermove', x, y - 6)
    pointer(t, 'pointermove', x, y - 40)
    pointer(t, 'pointerup', x, y - 40)
    // The browser takes the gesture over for a native scroll.
    pointer(t, 'pointerdown', x, y)
    pointer(t, 'pointercancel', x, y)
    pointer(t, 'pointerup', x, y)
    // A long press.
    pointer(t, 'pointerdown', x, y)
    await new Promise((r) => setTimeout(r, 650))
    pointer(t, 'pointerup', x, y)
    await new Promise((r) => setTimeout(r, 50))
    expect(count()).toBe(0)

    // A tap, with a little jitter.
    pointer(t, 'pointerdown', x, y)
    pointer(t, 'pointermove', x + 3, y + 2)
    pointer(t, 'pointerup', x + 3, y + 2)
    await vi.waitFor(() => expect(count()).toBe(1))
  })

  it('confirms an add and offers Undo', async () => {
    await mount(PHONE)
    await userEvent.click(tile('Croissant'))
    await vi.waitFor(() => expect(count()).toBe(1))
    await vi.waitFor(() => expect(button('Undo')).toBeTruthy())
    await userEvent.click(button('Undo'))
    await vi.waitFor(() => expect(count()).toBe(0))
  })
})

describe('the item sheet', () => {
  it('blocks Add until required modifiers are chosen', async () => {
    await mount(PHONE)
    await userEvent.click(tile('Latte'))
    await vi.waitFor(() => expect(button(/^Choose Milk/)).toBeTruthy())
    // Still tappable while blocked, to point at what's missing (aria-disabled, not disabled).
    button(/^Choose Milk/).click()
    await vi.waitFor(() => expect(byText('[role=alert]', /Choose one/)).toBeTruthy())
    expect(count()).toBe(0)

    // Big options: every choice is a row or segment of at least 48px, prices on one line.
    const options = [...document.querySelectorAll<HTMLElement>('[role=radio], [role=checkbox]')]
    expect(options.length).toBeGreaterThan(0)
    for (const o of options)
      expect(Math.round(o.getBoundingClientRect().height)).toBeGreaterThanOrEqual(48)

    await userEvent.click(byText('[role=radio]', /^Oat/) as HTMLElement)
    await userEvent.click(byText('[role=checkbox]', /^Extra shot/) as HTMLElement)
    await vi.waitFor(() => expect(button('Add · $5.50')).toBeTruthy()) // 3.75 + 0.75 + 1.00
    expect(onScreen(button('Add · $5.50'))).toBe(true)
    await userEvent.click(button('Add · $5.50'))
    await vi.waitFor(() => expect(count()).toBe(1))
    expect(total().textContent).toBe('$6.05') // + 10% tax
  })
})

describe('customer display', () => {
  it('follows the sale: the cart, what is left to pay, the change, then a welcome', async () => {
    const sent: DisplayState[] = []
    const last = () => sent[sent.length - 1]
    await mount(TABLET, undefined, { send: (state) => sent.push(state) })
    await vi.waitFor(() => expect(last()?.kind).toBe('idle'))

    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Croissant'))
    await vi.waitFor(() =>
      expect(last()).toMatchObject({
        kind: 'cart',
        lines: [{ name: 'Croissant', quantity: 2, amountMinor: 600 }],
        taxMinor: 60,
        totalMinor: 660,
      }),
    )

    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(last()).toMatchObject({ kind: 'pay', dueMinor: 660, qr: null }))
    await userEvent.click(button('Cash'))
    await userEvent.click(labelled('Split between more'))
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() =>
      expect(last()).toMatchObject({ kind: 'pay', paidMinor: 330, dueMinor: 330 }),
    )

    await userEvent.click(button('Cash'))
    await userEvent.click(button('$5.00'))
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() => expect(last()).toMatchObject({ kind: 'done', changeMinor: 170 }))

    await userEvent.click(button('New sale'))
    await vi.waitFor(() => expect(last()?.kind).toBe('idle'))
    // Only changes are sent.
    const kinds = sent.map((s) => s.kind)
    expect(kinds.filter((k, i) => k === kinds[i - 1] && k === 'idle')).toEqual([])
  })
})

describe('payment', () => {
  it('splits a bill between cash and a card terminal, then shows the change', async () => {
    const fake = await mount(TABLET)
    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Croissant'))
    await vi.waitFor(() => expect(total().textContent).toBe('$6.60'))
    await userEvent.click(button(/^Charge$/))

    await vi.waitFor(() => expect(button('Cash')).toBeTruthy())
    await userEvent.click(button('Cash'))
    await userEvent.click(labelled('Split between more'))
    await userEvent.click(button('$5.00'))
    await vi.waitFor(() => expect(byText('[role=status]', 'Change $1.70')).toBeTruthy())
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() => expect(byText('[role=status]', /\$3\.30 left to pay/)).toBeTruthy())

    await userEvent.click(button('Card'))
    await userEvent.click(button(/^Approved on the terminal/))
    await vi.waitFor(() => expect(byText('span', 'Paid')).toBeTruthy())
    expect(fake.calls).toEqual([
      'open:',
      'pay:CASH:330:0',
      'pay:CARD:330:0',
      expect.stringMatching(/^complete:/),
    ])
    await userEvent.click(button('New sale'))
    await vi.waitFor(() => expect(total().textContent).toBe('$0.00'))
  })

  it("discounts the order, asking for a manager's PIN over the limit", async () => {
    const fake = await mount(TABLET, {
      discounts: {
        limitBps: 1000,
        managerPin: '2222',
        reasons: ['Staff meal', 'Regular customer'],
      },
    })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Croissant'))
    await vi.waitFor(() => expect(total().textContent).toBe('$6.60'))
    await userEvent.click(button(/^Charge$/))

    await vi.waitFor(() => expect(button('Discount')).toBeTruthy())
    await userEvent.click(button('Discount'))
    await vi.waitFor(() => expect(button('20%')).toBeTruthy())
    await userEvent.click(button('20%'))
    await userEvent.click(button('Apply discount'))
    // Over the 10% limit: a manager's PIN, then the same discount again.
    await vi.waitFor(() => expect(byText('label', /manager's approval/)).toBeTruthy())
    await userEvent.type(document.querySelector('input[type=password]') as HTMLElement, '2222')
    await userEvent.click(button('Approve and apply'))

    // 20% of $6.00 before tax: $1.20 off, $5.28 to pay.
    await vi.waitFor(() => expect(byText('span', '$5.28')).toBeTruthy())
    expect(byText('span', '−$1.20')).toBeTruthy()
    expect(fake.calls).toContain('discount:order:PERCENT:2000:Staff meal:approved')

    await userEvent.click(
      document.querySelector('[aria-label="Remove Staff meal"]') as HTMLButtonElement,
    )
    await vi.waitFor(() => expect(byText('span', '$6.60')).toBeTruthy())
    expect(fake.calls.some((c) => c.startsWith('remove-discount:'))).toBe(true)
  })

  it('shows pinned items first in Popular, then the best-sellers', async () => {
    await mount(TABLET, { pinned: ['Brownie'] })
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Popular"] [data-item]')).toBeTruthy(),
    )
    const popular = [
      ...document.querySelectorAll<HTMLElement>('[aria-label="Popular"] [data-item] span'),
    ]
    expect(popular[0]?.textContent).toBe('Brownie')
  })

  it('marks an item sold out with a long press, and puts it back on sale', async () => {
    const fake = await mount(TABLET, { availability: true })
    tile('Croissant').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    await vi.waitFor(() => expect(button('Mark sold out')).toBeTruthy())
    await userEvent.click(button('Mark sold out'))
    await vi.waitFor(() => expect(tile('Croissant').textContent).toContain('Sold out'))
    expect(fake.calls.some((c) => c.endsWith(':false') && c.startsWith('availability:'))).toBe(true)
    // Tapping a sold-out item doesn't add it: it offers to put it back.
    await userEvent.click(tile('Croissant'))
    await vi.waitFor(() => expect(button('Back on sale')).toBeTruthy())
    expect(total().textContent).toBe('$0.00')
    await userEvent.click(button('Back on sale'))
    await vi.waitFor(() => expect(tile('Croissant').textContent).not.toContain('Sold out'))
  })

  it('applies a promo code, and says why one does not work', async () => {
    const fake = await mount(TABLET, {
      discounts: { limitBps: 1000, managerPin: '2222', reasons: [], codes: { WELCOME10: 1000 } },
    })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Code')).toBeTruthy())
    await userEvent.click(button('Code'))
    await userEvent.fill(page.getByLabelText('Promo code'), 'nope')
    await userEvent.click(button('Apply'))
    await vi.waitFor(() => expect(byText('p', /NOPE isn't a promo code here/)).toBeTruthy())

    await userEvent.fill(page.getByLabelText('Promo code'), 'welcome10')
    await userEvent.click(button('Apply'))
    // 10% of $6.00: $0.60 off, $5.94 to pay.
    await vi.waitFor(() => expect(byText('span', '−$0.60')).toBeTruthy())
    expect(fake.calls).toContain('code:WELCOME10')
    await userEvent.click(
      document.querySelector('[aria-label="Remove 10% off"]') as HTMLButtonElement,
    )
    await vi.waitFor(() => expect(byText('span', '$6.60')).toBeTruthy())
  })

  it('puts a customer on the sale, spends their points, and shows what they earned', async () => {
    const fake = await mount(TABLET, {
      discounts: { limitBps: 1000, managerPin: '2222', reasons: [] },
      customers: { people: [{ name: 'Ada', phone: '5550100', points: 500 }], redemptionRate: 200 },
    })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Add customer')).toBeTruthy())
    await userEvent.click(button('Add customer'))
    await userEvent.fill(page.getByLabelText('Search customers'), 'ad')
    await vi.waitFor(() => expect(button(/^Ada/)).toBeTruthy())
    await userEvent.click(button(/^Ada/))
    await vi.waitFor(() =>
      expect(document.querySelector('[data-points]')?.textContent).toBe('500 points · worth $2.50'),
    )

    await userEvent.click(button('Use points'))
    await userEvent.click(button('Take $2.50 off'))
    // $6.60 − $2.50 of points before tax: $3.50 + 10% = $3.85.
    await vi.waitFor(() => expect(byText('span', '−$2.50')).toBeTruthy())
    expect(fake.calls).toContain('redeem:250:500')
    expect(document.querySelector('[data-points]')?.textContent).toBe('0 points')
    // Changing the customer now would leave points spent for someone else.
    expect(button('Use points')).toBeUndefined()

    await userEvent.click(
      document.querySelector('[aria-label="Remove Points"]') as HTMLButtonElement,
    )
    await vi.waitFor(() =>
      expect(document.querySelector('[data-points]')?.textContent).toBe('500 points · worth $2.50'),
    )
    await userEvent.click(button('Use points'))
    await userEvent.fill(page.getByLabelText('Take off with points'), '1.00')
    await userEvent.click(button('Take $1.00 off'))
    await vi.waitFor(() => expect(byText('span', '−$1.00')).toBeTruthy())

    await userEvent.click(button(/Cash/))
    await userEvent.click(button('Exact'))
    await userEvent.click(button(/^Take .* cash$/))
    await vi.waitFor(() => expect(document.querySelector('[data-loyalty]')).toBeTruthy())
    // $5.50 paid → 55 points; 300 were left.
    expect(document.querySelector('[data-loyalty]')?.textContent).toBe(
      '+55 points · 355 points now',
    )
  })

  it('adds a new customer from what was searched', async () => {
    const fake = await mount(TABLET, {
      customers: { people: [], redemptionRate: 200 },
    })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Add customer')).toBeTruthy())
    await userEvent.click(button('Add customer'))
    await userEvent.fill(page.getByLabelText('Search customers'), '555 0199')
    await vi.waitFor(() => expect(byText('p', 'No customer found.')).toBeTruthy())
    await userEvent.click(button('New customer'))
    expect((page.getByLabelText('Phone').element() as HTMLInputElement).value).toBe('555 0199')
    await userEvent.fill(page.getByLabelText('Name'), 'Grace')
    await userEvent.click(button('Save and add to the order'))
    await vi.waitFor(() => expect(byText('span', 'Grace')).toBeTruthy())
    expect(fake.calls).toContain('customer:Grace:555 0199:')
    // No points yet: nothing to spend.
    expect(button('Use points')).toBeUndefined()
  })

  it("offers the business's own payment types, and asks for a reference when required", async () => {
    const fake = await mount(TABLET, {
      paymentTypes: [{ name: 'Bank transfer', method: 'OTHER', requireReference: true }],
    })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Cash')).toBeTruthy())
    expect(button('Card')).toBeUndefined() // this business has no card terminal

    await userEvent.click(button('Bank transfer'))
    const record = () => button(/^Record \$3\.30 Bank transfer/)
    await vi.waitFor(() => expect(record()).toBeTruthy())
    expect(record().disabled).toBe(true)
    await userEvent.fill(page.getByLabelText('Reference'), 'TR-88')
    await userEvent.click(record())
    await vi.waitFor(() => expect(byText('span', 'Paid')).toBeTruthy())
    expect(fake.calls[1]).toBe('pay:OTHER:330:0:TR-88')
    // The receipt names it as the business does.
    expect(byText('dt', 'Bank transfer')).toBeTruthy()
  })
})

describe('tax included in prices', () => {
  it('shows the total as the sum of prices, and the tax inside it, on the cart and receipt', async () => {
    await mount(TABLET, { pricesIncludeTax: true })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(tile('Brownie'))
    await vi.waitFor(() => expect(total().textContent).toBe('$6.00')) // 3.00 + 3.00, nothing added
    expect(byText('dt', 'Subtotal')).toBeUndefined()
    expect(byText('dd', '$0.55')).toBeTruthy() // 600 × 10/110 = 54.5 → 55
    expect(byText('dt', 'Includes tax')).toBeTruthy()

    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Cash')).toBeTruthy())
    await userEvent.click(button('Cash'))
    await userEvent.click(button(/^Take \$6\.00 cash/))
    await vi.waitFor(() => expect(byText('span', 'Paid')).toBeTruthy())
    expect(byText('dt', 'Includes tax')).toBeTruthy()
    expect(byText('dt', 'Tax')).toBeUndefined()
  })
})

describe('tax documents', () => {
  it('invoices a business at checkout, adding its tax details, and shows the document', async () => {
    const fake = await mount(TABLET, { invoices: true })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Cash')).toBeTruthy())
    expect(document.querySelector('[data-buyer]')?.textContent).toBe('Consumer')

    await userEvent.click(button(/Business invoice/))
    await userEvent.click(button(/New business/))
    const save = () => button(/^(Save and use|Fill in)/)
    await vi.waitFor(() => expect(save()).toBeTruthy())
    expect(save().disabled).toBe(true)
    await userEvent.fill(page.getByLabelText('NIT'), '06140101001010')
    await userEvent.fill(page.getByLabelText('Legal name'), 'Empresa S.A.')
    await userEvent.fill(page.getByLabelText('Address'), 'Col. Escalón')
    await userEvent.click(button('Save and use'))
    await vi.waitFor(() =>
      expect(document.querySelector('[data-buyer]')?.textContent).toBe(
        'Empresa S.A. · 06140101001010',
      ),
    )

    await userEvent.click(button('Cash'))
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() => expect(byText('span', 'Paid')).toBeTruthy())
    expect(fake.calls).toContain('tax-profile:06140101001010')
    expect(fake.calls.at(-1)).toMatch(/^complete:.+/)
    const fiscal = document.querySelector('[data-fiscal]') as HTMLElement
    expect(fiscal.textContent).toContain('Comprobante de crédito fiscal')
    expect(fiscal.querySelector('svg')).toBeTruthy() // the QR code
  })
})

describe('tabs', () => {
  it('opens a tab, adds to it later, and charges it', async () => {
    const fake = await mount(TABLET)
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button('Open tab'))
    await userEvent.fill(page.getByLabelText('Name'), 'Table 4')
    await userEvent.click(byText('[role=dialog] button', 'Open tab') as HTMLElement)
    await vi.waitFor(() => expect(count()).toBe(0))

    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(button(/Table 4/)).toBeTruthy())
    await userEvent.click(button(/Table 4/))
    await vi.waitFor(() => expect(byText('aside div', 'Table 4')).toBeTruthy())
    await userEvent.click(tile('Brownie'))
    await userEvent.click(button('Charge tab'))
    await vi.waitFor(() => expect(byText('span', '$6.60')).toBeTruthy())
    expect(fake.calls.slice(0, 2)).toEqual(['open:Table 4', expect.stringMatching(/^add:.+:1$/)])
  })
})

describe('online orders', () => {
  it('shows paid orders to make, and marks them ready or cancels them', async () => {
    const fake = await mount(TABLET, {
      online: [
        { name: 'Ada', item: 'Croissant', pickupInMinutes: 60 },
        { name: 'Grace', item: 'Brownie' },
      ],
    })
    await vi.waitFor(() => expect(button(/Online/)?.textContent).toContain('2'))
    await userEvent.click(button(/Online/))
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid=online-order]')).toHaveLength(2),
    )
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid=online-order]')]
    // As soon as possible first, then by pickup time.
    expect(cards[0]?.textContent).toContain('Grace')
    expect(cards[0]?.textContent).toContain('As soon as possible')
    expect(cards[1]?.textContent).toMatch(/Ada.*Pickup/)

    await userEvent.click(cards[0]?.querySelector('button') as HTMLElement) // Ready
    await vi.waitFor(() => expect(button(/Online/)?.textContent).toMatch(/Online1$/))
    expect(fake.calls).toContain('online-ready:2')

    const ada = () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid=online-order]')].find((c) =>
        c.textContent?.includes('Ada'),
      ) as HTMLElement
    await userEvent.click(
      [...ada().querySelectorAll('button')].find(
        (b) => b.textContent === 'Cancel and refund',
      ) as HTMLElement,
    )
    await userEvent.fill(page.getByLabelText('Reason, for the customer'), 'Out of croissants.')
    // The confirmation's button, on top of the list's.
    const confirm = [...document.querySelectorAll<HTMLElement>('[role=dialog] button')]
      .filter((b) => b.textContent === 'Cancel and refund')
      .at(-1)
    await userEvent.click(confirm as HTMLElement)
    await vi.waitFor(() => expect(fake.calls).toContain('online-cancel:1:Out of croissants.'))
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid=online-order]')).toHaveLength(1),
    )
  })
})

describe('tables', () => {
  const table = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[data-table="${name}"]`) as HTMLButtonElement
  const dialog = (text: string | RegExp) => byText('[role=dialog] button', text) as HTMLElement

  it('opens a tab at a table, repeats a round, splits a guest off, merges and hands off', async () => {
    const fake = await mount(TABLET, { floor: true })
    await userEvent.click(tile('Croissant'))
    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(table('T1')).toBeTruthy())
    expect(document.querySelector('[data-floor-grid]')).toBeTruthy()
    expect(table('T1').getAttribute('aria-label')).toBe('T1: free table for 4')
    await userEvent.click(table('T1'))
    await vi.waitFor(() => expect(byText('aside div', 'New tab at T1')).toBeTruthy())
    await userEvent.click(button('Open at T1'))
    await vi.waitFor(() => expect(count()).toBe(0))
    expect(fake.calls).toEqual(['open:T1'])

    // The tile shows the tab; tapping it picks the tab.
    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(table('T1').getAttribute('aria-label')).toBe('T1: T1, $3.30 due'))
    await userEvent.click(table('T1'))
    await vi.waitFor(() => expect(labelled('More for this tab')).toBeTruthy())

    // Another round: the last round goes in the cart, then on the tab.
    await userEvent.click(labelled('More for this tab'))
    await userEvent.click(dialog(/^Another round/))
    await vi.waitFor(() => expect(count()).toBe(1))
    await userEvent.click(button('Add to tab'))
    await vi.waitFor(() => expect(fake.calls).toContainEqual(expect.stringMatching(/^add:.+:1$/)))

    // Move one croissant to a new check for Ben, at the same table.
    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(table('T1').getAttribute('aria-label')).toContain('$6.60'))
    await userEvent.click(table('T1'))
    await vi.waitFor(() => expect(labelled('More for this tab')).toBeTruthy())
    await userEvent.click(labelled('More for this tab'))
    await userEvent.click(dialog(/^Move items/))
    await vi.waitFor(() =>
      expect(document.querySelector('[role=dialog] [role=checkbox]')).toBeTruthy(),
    )
    await userEvent.click(document.querySelector('[role=dialog] [role=checkbox]') as HTMLElement)
    await userEvent.fill(page.getByLabelText('Name of the new check'), 'Ben')
    await userEvent.click(dialog('Move 1 item'))
    await vi.waitFor(() => expect(fake.calls).toContain('move-lines:1:1'))
    await vi.waitFor(() =>
      expect(byText('[data-sonner-toast]', /Moved 1 item to Ben/)).toBeTruthy(),
    )

    // Two checks at T1: a chooser. Merge Ben's back into T1.
    await userEvent.click(labelled('Stop adding to this tab'))
    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(table('T1').getAttribute('aria-label')).toContain('2 checks'))
    await userEvent.click(table('T1'))
    await vi.waitFor(() => expect(dialog(/New check at T1/)).toBeTruthy())
    await userEvent.click(dialog(/^Ben/))
    await vi.waitFor(() => expect(labelled('More for this tab')).toBeTruthy())
    await userEvent.click(labelled('More for this tab'))
    await userEvent.click(dialog(/^Merge into another tab/))
    await vi.waitFor(() => expect(dialog(/^T1/)).toBeTruthy())
    await userEvent.click(dialog(/^T1/))
    await vi.waitFor(() => expect(fake.calls).toContain('merge:2'))

    // End of the shift: give my tabs to Rosa.
    await userEvent.click(labelled('Stop adding to this tab'))
    await userEvent.click(button(/Tabs/))
    await vi.waitFor(() => expect(dialog(/Hand off my tabs \(1\)/)).toBeTruthy())
    await userEvent.click(dialog(/Hand off my tabs/))
    await vi.waitFor(() => expect(dialog(/^Rosa/)).toBeTruthy())
    expect(dialog(/^Ana/)).toBeUndefined()
    await userEvent.click(dialog(/^Rosa/))
    await vi.waitFor(() => expect(fake.calls).toContain('hand-off:1:Rosa'))
  })

  it('splits the bill evenly, counting down as each guest pays', async () => {
    const fake = await mount(TABLET)
    for (let i = 0; i < 3; i++) await userEvent.click(tile('Croissant'))
    await vi.waitFor(() => expect(total().textContent).toBe('$9.90'))
    await userEvent.click(button(/^Charge$/))
    await vi.waitFor(() => expect(button('Cash')).toBeTruthy())
    await userEvent.click(button('Cash'))
    for (let i = 0; i < 2; i++) await userEvent.click(labelled('Split between more'))
    await vi.waitFor(() => expect(byText('p', 'Guest 1 of 3 · $3.30 each')).toBeTruthy())
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() => expect(byText('[role=status]', /\$6\.60 left to pay/)).toBeTruthy())
    await userEvent.click(button('Cash'))
    expect(byText('p', 'Guest 2 of 3 · $3.30 each')).toBeTruthy()
    await userEvent.click(button(/^Take \$3\.30 cash/))
    await vi.waitFor(() => expect(byText('[role=status]', /\$3\.30 left to pay/)).toBeTruthy())
    expect(fake.calls.filter((c) => c.startsWith('pay:'))).toEqual([
      'pay:CASH:330:0',
      'pay:CASH:330:0',
    ])
  })
})
