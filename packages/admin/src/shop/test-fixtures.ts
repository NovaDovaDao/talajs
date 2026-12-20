import type { ShopMenu, ShopOrder } from '@talajs/contracts'

/** A menu and an order for the widget's browser tests, as the shop API returns them. */

export const ID = (n: number) => `0190f5a0-0000-7000-8000-${String(n).padStart(12, '0')}`
export const zone = 'America/El_Salvador'
export const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
  new Date(Date.now() + 86_400_000),
)
export const slot = `${tomorrow}T16:30:00.000Z`

export function menuFixture(): ShopMenu {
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
    channel: { name: 'Café', title: 'Café', theme: {}, logoUrl: null },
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

export function orderFixture(): ShopOrder {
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
    theme: null,
    checkoutUrl: null,
    payments: [{ provider: 'fake', label: 'Wallet', hint: null }],
    tipPercents: [10],
    canceledReason: null,
    placedAt: new Date().toISOString(),
  }
}
