import {
  allocateDiscounts,
  type Customer,
  type Order,
  priceOrder,
  type TaxProfile,
  uuidv7,
} from '@talajs/contracts'
import type { Catalog, LineInput, RegisterData, Tender } from '../src/data'

const now = () => new Date().toISOString()
const id = () => crypto.randomUUID()

/** A café menu: enough items to scroll on a phone, sizes, a required milk choice and extras. */
export function cafeCatalog(): Catalog {
  const storeId = id()
  const tax = { id: id(), name: 'VAT', rateBps: 1000, archivedAt: null }
  const coffee = { id: id(), name: 'Coffee', parentId: null, archivedAt: null }
  const bakery = { id: id(), name: 'Bakery', parentId: null, archivedAt: null }
  const mod = (name: string, priceDeltaMinor: number) => ({
    id: id(),
    name,
    priceDeltaMinor,
    archivedAt: null,
    stockLevelId: null,
  })
  const milk = {
    id: id(),
    name: 'Milk',
    minSelect: 1,
    maxSelect: 1,
    archivedAt: null,
    modifiers: [mod('Whole', 0), mod('Oat', 75), mod('Almond', 75), mod('Skim', 0)],
  }
  const extras = {
    id: id(),
    name: 'Extras',
    minSelect: 0,
    maxSelect: 3,
    archivedAt: null,
    modifiers: [
      mod('Extra shot', 100),
      mod('Vanilla syrup', 60),
      mod('Caramel syrup', 60),
      mod('Whipped cream', 50),
      mod('Cinnamon', 0),
    ],
  }
  const variant = (name: string, priceMinor: number) => ({
    id: id(),
    name,
    priceMinor,
    currency: 'USD',
    sku: null,
    archivedAt: null,
    stockLevelId: null,
  })
  const item = (
    name: string,
    categoryIds: string[],
    variants: ReturnType<typeof variant>[],
    modifierGroupIds: string[] = [],
  ) => ({
    id: id(),
    name,
    description: null,
    categoryIds,
    taxRateId: tax.id,
    variants,
    modifierGroupIds,
    images: [],
    archivedAt: null,
  })
  const items = [
    item('Croissant', [bakery.id], [variant('Each', 300)]),
    item(
      'Latte',
      [coffee.id],
      [variant('8 oz', 375), variant('12 oz', 425), variant('16 oz', 475)],
      [milk.id, extras.id],
    ),
    item('Espresso', [coffee.id], [variant('Single', 200)], [extras.id]),
    item('Brownie', [bakery.id], [variant('Each', 300)]),
    ...Array.from({ length: 24 }, (_, i) =>
      item(`Pastry ${i + 1}`, [bakery.id], [variant('Each', 250 + i * 10)]),
    ),
  ]
  return {
    store: {
      id: storeId,
      name: 'Main',
      slug: 'main',
      currency: 'USD',
      timezone: 'America/El_Salvador',
      pricesIncludeTax: false,
      dayCutoffMinutes: 240,
      kitchenSince: null,
      archivedAt: null,
    },
    items,
    modifierGroups: [milk, extras],
    categories: [coffee, bakery],
    taxRates: [tax],
    storeItems: [],
    paymentTypes: [],
  } as unknown as Catalog
}

/** RegisterData in memory: prices orders with `priceOrder`, records every call. */
export function fakeData(
  catalog = cafeCatalog(),
  opts: {
    paymentTypes?: { name: string; method: 'CARD' | 'OTHER'; requireReference?: boolean }[]
    /** VAT-style: prices already include their tax. */
    pricesIncludeTax?: boolean
    /** The business issues tax documents: business invoices at checkout. */
    invoices?: boolean
    /** Staff can mark items sold out from the register. */
    availability?: boolean
    /** The store takes online orders: these arrive paid (`arriveOnline` adds more). */
    online?: { name: string; item: string; pickupInMinutes?: number }[]
    /** Items (by name) pinned first in the Popular row. */
    pinned?: string[]
    /** Manual discounts: staff up to `limitBps`, more with the manager's PIN. */
    discounts?: {
      limitBps: number
      managerPin: string
      reasons: string[]
      /** Promo codes: percent off the whole order, in basis points. */
      codes?: Record<string, number>
    }
    /** Customers with points; 10 points per $1 earned, `redemptionRate` points per $1 off. */
    customers?: {
      people: { name: string; phone?: string; points: number }[]
      redemptionRate: number
    }
  } = {},
) {
  if (opts.pricesIncludeTax) catalog.store.pricesIncludeTax = true
  for (const name of opts.pinned ?? []) {
    const item = catalog.items.find((i) => i.name === name)
    if (item) {
      catalog.storeItems.push({
        storeId: catalog.store.id,
        itemId: item.id,
        available: true,
        priceOverrideMinor: null,
        pinned: true,
      })
    }
  }
  catalog.paymentTypes = (opts.paymentTypes ?? [{ name: 'Card', method: 'CARD' }]).map((t, i) => ({
    id: id(),
    name: t.name,
    method: t.method,
    requireReference: t.requireReference ?? false,
    position: i,
    fiscal: {},
    archivedAt: null,
    createdAt: now(),
    updatedAt: now(),
  }))
  const orders = new Map<string, Order>()
  const calls: string[] = []
  let number = 0
  const variants = new Map(
    catalog.items.flatMap((i) => i.variants.map((v) => [v.id, { item: i, variant: v }] as const)),
  )
  const modifiers = new Map(
    catalog.modifierGroups.flatMap((g) => g.modifiers.map((m) => [m.id, m] as const)),
  )
  const people: Customer[] = (opts.customers?.people ?? []).map((p) => ({
    id: id(),
    name: p.name,
    phone: p.phone ?? null,
    email: null,
    marketingOptIn: false,
    tags: [],
    loyaltyPoints: p.points,
    referredById: null,
    archivedAt: null,
    createdAt: now(),
    updatedAt: now(),
  }))
  const summary = (c: Customer) => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    loyaltyPoints: c.loyaltyPoints,
  })
  /** Points spent per discount, to give back. */
  const spent = new Map<string, { customerId: string; points: number }>()
  const rate = (taxRateId: string | null) =>
    catalog.taxRates.find((r) => r.id === taxRateId)?.rateBps ?? 0

  const reprice = (o: Order): Order => {
    const gross = o.lines.map(
      (l) =>
        (l.unitPriceMinor + l.modifiers.reduce((s, m) => s + m.priceDeltaMinor, 0)) * l.quantity,
    )
    const discounts = o.discounts ?? []
    const allocated = allocateDiscounts(
      o.lines.map((l, i) => ({ id: l.id, totalMinor: gross[i] ?? 0 })),
      discounts.map((d) => ({ id: d.id, lineId: d.lineId, kind: d.kind, value: d.value })),
    )
    const p = priceOrder({
      currency: o.currency,
      pricesIncludeTax: catalog.store.pricesIncludeTax,
      lines: o.lines.map((l) => ({
        unitPriceMinor: l.unitPriceMinor,
        quantity: l.quantity,
        modifierDeltasMinor: l.modifiers.map((m) => m.priceDeltaMinor),
        taxRateBps: l.taxRateBps,
        discountMinor: allocated.byLine.get(l.id) ?? 0,
      })),
    })
    const paid = o.payments.reduce((s, x) => s + x.amountMinor, 0)
    const tips = o.payments.reduce((s, x) => s + x.tipMinor, 0)
    return {
      ...o,
      lines: o.lines.map((l, i) => ({
        ...l,
        lineTotalMinor: p.lines[i]?.lineTotalMinor ?? 0,
        discountMinor: p.lines[i]?.discountMinor ?? 0,
      })),
      discounts: discounts.map((d) => ({ ...d, amountMinor: allocated.amounts.get(d.id) ?? 0 })),
      discountMinor: p.discountMinor,
      subtotalMinor: p.subtotalMinor,
      taxMinor: p.taxMinor,
      totalMinor: p.totalMinor,
      paidMinor: paid,
      tipMinor: tips,
      balanceDueMinor: o.status === 'OPEN' ? Math.max(p.totalMinor - paid, 0) : 0,
      version: o.version + 1,
      updatedAt: now(),
    }
  }
  const toLines = (lines: LineInput[]) =>
    lines.map((l) => {
      const found = variants.get(l.variantId)
      if (!found) throw new Error('Unknown variant')
      return {
        id: l.id,
        variantId: l.variantId,
        itemName: found.item.name,
        variantName: found.item.variants.length > 1 ? found.variant.name : null,
        unitPriceMinor: found.variant.priceMinor,
        quantity: l.quantity,
        taxRateBps: rate(found.item.taxRateId),
        modifiersTotalMinor: 0,
        lineTotalMinor: 0,
        discountMinor: 0,
        note: l.note ?? null,
        modifiers: l.modifierIds.map((mid) => {
          const m = modifiers.get(mid)
          return {
            id: mid,
            modifierId: mid,
            name: m?.name ?? '',
            priceDeltaMinor: m?.priceDeltaMinor ?? 0,
          }
        }),
        addedAt: now(),
        addedBy: 'test',
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
      }
    })
  const save = (o: Order) => {
    orders.set(o.id, o)
    return structuredClone(o)
  }
  const get = (orderId: string) => {
    const o = orders.get(orderId)
    if (!o) throw new Error('Unknown order')
    return o
  }

  const data: RegisterData = {
    key: 'fake',
    async loadCatalog() {
      // A new object each time, as from the network: React sees the change.
      return { ...catalog, storeItems: [...catalog.storeItems] }
    },
    async loadFavourites() {
      return [catalog.items[1]?.id ?? '', catalog.items[0]?.id ?? '']
    },
    async loadOpenTabs() {
      return [...orders.values()].filter((o) => o.isTab && o.status === 'OPEN')
    },
    async loadOrder(orderId) {
      return structuredClone(get(orderId))
    },
    async openOrder(input) {
      calls.push(`open:${input.tabName ?? ''}`)
      const o = {
        id: input.id,
        storeId: catalog.store.id,
        terminalId: null,
        customerId: null,
        staffProfileId: null,
        number: String(++number),
        status: 'OPEN',
        source: 'POS',
        isTab: !!input.tabName,
        tabName: input.tabName ?? null,
        note: null,
        currency: catalog.store.currency,
        pricesIncludeTax: catalog.store.pricesIncludeTax,
        taxProfileId: null,
        subtotalMinor: 0,
        discountMinor: 0,
        taxMinor: 0,
        totalMinor: 0,
        tipMinor: 0,
        paidMinor: 0,
        refundedMinor: 0,
        balanceDueMinor: 0,
        receiptSentAt: null,
        version: 0,
        openedAt: now(),
        openedBy: 'test',
        completedAt: null,
        completedBy: null,
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
        createdAt: now(),
        updatedAt: now(),
        lines: toLines(input.lines),
        payments: [],
        refunds: [],
        discounts: [],
        fiscal: null,
        customer: null,
        loyalty: null,
      } as unknown as Order
      return save(reprice(o))
    },
    async addLines(order, lines) {
      calls.push(`add:${order.id}:${lines.length}`)
      const o = get(order.id)
      return save(reprice({ ...o, lines: [...o.lines, ...toLines(lines)] } as Order))
    },
    async pay(order, tender: Tender) {
      calls.push(
        `pay:${tender.method}:${tender.amountMinor}:${tender.tipMinor}${tender.reference ? `:${tender.reference}` : ''}`,
      )
      const type = catalog.paymentTypes.find((t) => t.id === tender.paymentTypeId)
      const o = get(order.id)
      if (tender.amountMinor > o.balanceDueMinor) throw new Error('More than the balance due')
      const payment = {
        id: tender.id,
        orderId: o.id,
        method: tender.method,
        provider: type ? 'external' : null,
        paymentTypeId: type?.id ?? null,
        label: type?.name ?? 'Cash',
        status: 'SUCCESS',
        amountMinor: tender.amountMinor,
        tipMinor: tender.tipMinor,
        currency: o.currency,
        externalId: null,
        asset: null,
        failureReason: null,
        checkoutToken: null,
        checkoutUrl: null,
        expiresAt: null,
        payer: null,
        reference: tender.reference ?? null,
        createdAt: now(),
        updatedAt: now(),
      }
      return save(reprice({ ...o, payments: [...o.payments, payment] } as Order))
    },
    async complete(order, options) {
      calls.push(`complete:${options?.taxProfileId ?? ''}`)
      const o = get(order.id)
      if (o.balanceDueMinor > 0) throw new Error('Balance due')
      const business = options?.taxProfileId
      const fiscal = opts.invoices
        ? {
            id: id(),
            orderId: o.id,
            storeId: o.storeId,
            kind: business ? 'sv:03' : 'sv:01',
            label: business ? 'Comprobante de crédito fiscal' : 'Factura',
            number: `DTE-${business ? '03' : '01'}-M001P001-000000000000001`,
            externalId: 'ABCD-1234',
            status: 'PENDING' as const,
            stamp: null,
            qrUrl: 'https://admin.factura.gob.sv/consultaPublica?ambiente=00&codGen=ABCD-1234',
            relatedId: null,
            issuedAt: now(),
            acceptedAt: null,
            lastError: null,
            adjustable: false,
            receipt: [{ label: 'Número de control', value: 'DTE-01-M001P001-000000000000001' }],
          }
        : null
      const person = people.find((c) => c.id === o.customerId)
      let loyalty = o.loyalty
      if (person) {
        const earned = Math.floor((o.totalMinor * 10) / 100)
        person.loyaltyPoints += earned
        loyalty = { earned, redeemed: o.loyalty?.redeemed ?? 0 }
      }
      return save({
        ...o,
        status: 'COMPLETED',
        completedAt: now(),
        taxProfileId: business ?? null,
        fiscal,
        loyalty,
        customer: person ? summary(person) : o.customer,
      } as Order)
    },
  }
  if (opts.availability) {
    data.availability = {
      async set(itemId, available) {
        calls.push(`availability:${itemId}:${available}`)
        catalog.storeItems = [
          ...catalog.storeItems.filter((s) => s.itemId !== itemId),
          { storeId: catalog.store.id, itemId, available, priceOverrideMinor: null, pinned: false },
        ]
      },
    }
  }
  if (opts.discounts) {
    const { limitBps, managerPin, reasons, codes } = opts.discounts
    data.discounts = {
      reasons,
      async add(order, input) {
        const o = get(order.id)
        const approved = input.approvalPin === managerPin
        if (input.approvalPin && !approved) {
          throw Object.assign(new Error("That PIN isn't a manager's"), {
            code: 'approval_required',
          })
        }
        if (input.kind === 'PERCENT' && input.value > limitBps && !approved) {
          throw Object.assign(new Error("Over 10% needs a manager's approval"), {
            code: 'approval_required',
          })
        }
        calls.push(
          `discount:${input.lineId ?? 'order'}:${input.kind}:${input.value}:${input.reason}${approved ? ':approved' : ''}`,
        )
        const discount = {
          id: input.id,
          lineId: input.lineId ?? null,
          source: 'MANUAL' as const,
          promotionId: null,
          code: null,
          paymentId: null,
          label: input.reason,
          kind: input.kind,
          value: input.value,
          amountMinor: 0,
          addedLine: false,
          appliedBy: 'me',
          approvedBy: approved ? 'staff:manager' : null,
          createdAt: now(),
        }
        return save(reprice({ ...o, discounts: [...o.discounts, discount] }))
      },
      async remove(order, discountId) {
        calls.push(`remove-discount:${discountId}`)
        const o = get(order.id)
        const back = spent.get(discountId)
        const person = back && people.find((c) => c.id === back.customerId)
        if (back && person) {
          person.loyaltyPoints += back.points
          spent.delete(discountId)
        }
        return save(
          reprice({
            ...o,
            discounts: o.discounts.filter((d) => d.id !== discountId),
            customer: person ? summary(person) : o.customer,
          }),
        )
      },
    }
    if (codes) {
      data.discounts.applyCode = async (order, entered) => {
        const code = entered.toUpperCase()
        const bps = codes[code]
        if (bps === undefined)
          throw new Error(`${code} isn't a promo code here. Check the spelling.`)
        calls.push(`code:${code}`)
        const o = get(order.id)
        const discount = {
          id: uuidv7(),
          lineId: null,
          source: 'PROMOTION' as const,
          promotionId: uuidv7(),
          code,
          paymentId: null,
          label: `${bps / 100}% off`,
          kind: 'PERCENT' as const,
          value: bps,
          amountMinor: 0,
          addedLine: false,
          appliedBy: 'me',
          approvedBy: null,
          createdAt: now(),
        }
        return save(reprice({ ...o, discounts: [...o.discounts, discount] }))
      }
    }
  }
  if (opts.customers) {
    const { redemptionRate } = opts.customers
    data.customers = {
      async search(q) {
        const needle = q.toLowerCase()
        return people.filter((c) => c.name?.toLowerCase().includes(needle) || c.phone?.includes(q))
      },
      async create(input) {
        calls.push(`customer:${input.name ?? ''}:${input.phone ?? ''}:${input.email ?? ''}`)
        const c: Customer = {
          id: id(),
          ...input,
          marketingOptIn: false,
          tags: [],
          loyaltyPoints: 0,
          referredById: null,
          archivedAt: null,
          createdAt: now(),
          updatedAt: now(),
        }
        people.push(c)
        return c
      },
      async attach(order, customerId) {
        calls.push(`attach:${customerId ?? 'none'}`)
        const o = get(order.id)
        if (o.discounts.some((d) => d.source === 'LOYALTY')) {
          throw new Error(
            'Points are spent on this order: take them off before changing the customer',
          )
        }
        const person = people.find((c) => c.id === customerId)
        return save({ ...o, customerId, customer: person ? summary(person) : null } as Order)
      },
      loyalty: {
        async program() {
          return {
            active: true,
            pointsPerUnit: 10,
            redemptionRate,
            minimumSpendMinor: 0,
            maxPointsPerOrder: 0,
            referrerBounty: 0,
            refereeWelcome: 0,
            tiers: [],
            updatedAt: now(),
          }
        },
        async redeem(order, input) {
          const o = get(order.id)
          const person = people.find((c) => c.id === o.customerId)
          if (!person) throw new Error('Add the customer to the order first')
          const points = Math.ceil((input.amountMinor * redemptionRate) / 100)
          if (points > person.loyaltyPoints) throw new Error('Not enough points')
          calls.push(`redeem:${input.amountMinor}:${points}`)
          person.loyaltyPoints -= points
          spent.set(input.id, { customerId: person.id, points })
          const discount = {
            id: input.id,
            lineId: null,
            source: 'LOYALTY' as const,
            promotionId: null,
            code: null,
            paymentId: null,
            label: 'Points',
            kind: 'AMOUNT' as const,
            value: input.amountMinor,
            amountMinor: 0,
            addedLine: false,
            appliedBy: 'me',
            approvedBy: null,
            createdAt: now(),
          }
          return save(
            reprice({
              ...o,
              discounts: [...o.discounts, discount],
              customer: summary(person),
              loyalty: { earned: 0, redeemed: (o.loyalty?.redeemed ?? 0) + points },
            }),
          )
        },
      },
    }
  }
  if (opts.invoices) {
    const profiles: TaxProfile[] = []
    data.invoices = {
      form: [
        { key: 'taxId', label: 'NIT', type: 'text', required: true },
        { key: 'legalName', label: 'Legal name', type: 'text', required: true },
        { key: 'address.line', label: 'Address', type: 'text', required: true },
      ],
      async search(q) {
        return profiles.filter((p) => p.taxId.startsWith(q) || p.legalName.includes(q))
      },
      async create(input) {
        const p = {
          id: id(),
          customerId: null,
          taxId: String(input.taxId),
          registration: null,
          legalName: String(input.legalName),
          tradeName: null,
          activityCode: null,
          activity: null,
          address: (input.address ?? {}) as Record<string, unknown>,
          email: null,
          phone: null,
          archivedAt: null,
          createdAt: now(),
          updatedAt: now(),
        }
        calls.push(`tax-profile:${p.taxId}`)
        profiles.push(p)
        return p
      },
    }
  }
  /** A paid online order arrives, for `item` (by name). */
  const arriveOnline = async (o: { name: string; item: string; pickupInMinutes?: number }) => {
    const item = catalog.items.find((i) => i.name === o.item)
    const variantId = item?.variants[0]?.id
    if (!variantId) throw new Error(`No item ${o.item}`)
    const placed = get(
      (
        await data.openOrder({
          id: uuidv7(),
          lines: [{ id: uuidv7(), variantId, quantity: 1, modifierIds: [] }],
        })
      ).id,
    )
    calls.pop()
    orders.set(placed.id, {
      ...placed,
      source: 'ONLINE',
      fulfillment: 'PAID',
      contactName: o.name,
      contactEmail: `${o.name.toLowerCase()}@example.com`,
      pickupAt: o.pickupInMinutes
        ? new Date(Date.now() + o.pickupInMinutes * 60_000).toISOString()
        : null,
      paidAt: now(),
    } as Order)
  }
  if (opts.online) {
    const seed = opts.online
    let seeded: Promise<void> | null = null
    const update = (order: Order, fields: Partial<Order>) =>
      save({ ...get(order.id), ...fields, version: get(order.id).version + 1 } as Order)
    data.online = {
      async list() {
        seeded ??= seed.reduce((p, o) => p.then(() => arriveOnline(o)), Promise.resolve())
        await seeded
        return [...orders.values()]
          .filter((o) => o.fulfillment === 'PAID' || o.fulfillment === 'READY')
          .map((o) => structuredClone(o))
      },
      async ready(order) {
        calls.push(`online-ready:${order.number}`)
        return update(order, { fulfillment: 'READY', readyAt: now() })
      },
      async pickedUp(order) {
        calls.push(`online-picked-up:${order.number}`)
        return update(order, { fulfillment: 'PICKED_UP', status: 'COMPLETED' })
      },
      async cancel(order, reason) {
        calls.push(`online-cancel:${order.number}:${reason}`)
        return update(order, { fulfillment: 'CANCELED', status: 'VOIDED', voidReason: reason })
      },
    }
  }
  return { data, orders, calls, arriveOnline }
}
