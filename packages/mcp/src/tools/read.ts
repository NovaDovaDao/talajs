import type {
  Category,
  Item,
  ModifierGroup,
  ModifierUsage,
  Order,
  Promotion,
  SalesReport,
  StockLevel,
  StockMovement,
  Store,
  TaxRate,
  Tenant,
} from '@talajs/contracts'
import { imageSrc } from '@talajs/contracts'
import { z } from 'zod'
import { localTime, money, today } from './format.js'
import { defineTool, READ, type StoreInfo, type ToolContext, ToolError } from './types.js'

interface Page<T> {
  data: T[]
  nextCursor: string | null
}

const Id = z.uuid()
const Search = z.string().trim().min(1).max(100)
const Cursor = z
  .string()
  .min(1)
  .max(500)
  .describe('`nextCursor` from the previous result, for the next page')
const Limit = z.number().int().min(1).max(100).default(25)
const LocalDate = z.iso.date().describe("A date in the store's time zone, YYYY-MM-DD")

const STORE_HINT =
  'Optional when the business has one store; otherwise pass a store id from get_business_overview.'

function storeOf(ctx: ToolContext, storeId: string | undefined): StoreInfo {
  if (storeId) {
    const store = ctx.stores.find((s) => s.id === storeId)
    if (!store) throw new ToolError('not_found', 'Unknown store, or not one you can access')
    return store
  }
  if (ctx.stores.length === 1) return ctx.stores[0] as StoreInfo
  throw new ToolError(
    'store_required',
    `Which store? ${ctx.stores.map((s) => `${s.name} (${s.id})`).join(', ') || 'There are none yet.'}`,
  )
}

const page = <T, R>(p: Page<T>, map: (row: T) => R) => ({
  results: p.data.map(map),
  nextCursor: p.nextCursor,
})

const variantOut = (v: Item['variants'][number]) => ({
  id: v.id,
  name: v.name,
  price: money(v.priceMinor, v.currency),
  sku: v.sku,
  stockLevelId: v.stockLevelId,
})

const groupOut = (g: ModifierGroup) => ({
  id: g.id,
  name: g.name,
  minSelect: g.minSelect,
  maxSelect: g.maxSelect,
  options: g.modifiers.map((m) => ({
    id: m.id,
    name: m.name,
    priceDeltaMinor: m.priceDeltaMinor,
    stockLevelId: m.stockLevelId,
  })),
})

const STOCK_NOTE =
  'Counts move with manual adjustments and with sales of variants or modifier options linked to this stock level, one unit per item sold. Tala has no recipes yet, so ingredients used in amounts (grams of beans, ml of milk) only change when counted by hand.'

export const readTools = [
  defineTool({
    name: 'get_business_overview',
    title: 'Business overview',
    description:
      'The business, its stores (currency, time zone, whether prices include tax) and tax rates, and your role. Call this first to learn store ids and time zones.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({}),
    async run(ctx) {
      const [tenant, stores, taxRates] = await Promise.all([
        ctx.get<Tenant>(''),
        ctx.get<Page<Store>>('/stores', { limit: 100 }),
        ctx.get<Page<TaxRate & { name: string; rateBps: number; id: string }>>('/tax-rates', {
          limit: 100,
        }),
      ])
      return {
        business: { id: tenant.id, name: tenant.name, currency: tenant.defaultCurrency },
        yourRole: ctx.role,
        canWrite: ctx.scopes.includes('tala:write'),
        stores: stores.data.map((s) => ({
          id: s.id,
          name: s.name,
          currency: s.currency,
          timezone: s.timezone,
          pricesIncludeTax: s.pricesIncludeTax,
          today: today(s.timezone),
        })),
        taxRates: taxRates.data.map((t) => ({ id: t.id, name: t.name, percent: t.rateBps / 100 })),
      }
    },
  }),

  defineTool({
    name: 'list_categories',
    title: 'List categories',
    description: 'Menu categories, optionally filtered by name.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ q: Search.optional(), cursor: Cursor.optional(), limit: Limit }),
    async run(ctx, input) {
      const p = await ctx.get<Page<Category>>('/categories', input)
      return page(p, (c) => ({ id: c.id, name: c.name, parentId: c.parentId }))
    },
  }),

  defineTool({
    name: 'list_promotions',
    title: 'List promotions',
    description:
      'Promotions and promo codes: when each applies (conditions, schedule, dates, stores), what it gives, whether it is active or paused, how many completed orders used it (orders refunded in full not counted) and what it took off in total. Conditions and rewards are in the same shape propose_promotion_change takes. Amounts in them are minor units; percentages are basis points (1000 = 10%).',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      includeArchived: z.boolean().default(false),
      cursor: Cursor.optional(),
      limit: Limit,
    }),
    async run(ctx, input) {
      const p = await ctx.get<Page<Promotion>>('/promotions', input)
      const tz = ctx.stores[0]?.timezone ?? 'UTC'
      return page(p, (r) => ({
        id: r.id,
        name: r.name,
        trigger: r.trigger,
        code: r.code,
        status: r.archivedAt ? 'ARCHIVED' : r.status,
        conditions: r.conditions,
        reward: r.reward,
        startsAt: localTime(r.startsAt, tz),
        endsAt: localTime(r.endsAt, tz),
        storeIds: r.storeIds,
        priority: r.priority,
        uses: r.redemptions,
        maxUses: r.maxRedemptions,
        discountGiven: money(r.discountMinor, ctx.currency),
      }))
    },
  }),

  defineTool({
    name: 'list_items',
    title: 'List menu items',
    description:
      'Menu items with their variants (sizes) and prices. Search by name with `q` (case-insensitive, partial), or filter by category.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      q: Search.optional(),
      categoryId: Id.optional(),
      cursor: Cursor.optional(),
      limit: Limit,
    }),
    async run(ctx, input) {
      const p = await ctx.get<Page<Item>>('/items', input)
      return page(p, (i) => ({
        id: i.id,
        name: i.name,
        variants: i.variants.map(variantOut),
        modifierGroupIds: i.modifierGroupIds,
        picture: i.images[0] ? imageSrc(i.images[0], 512) : null,
      }))
    },
  }),

  defineTool({
    name: 'get_item',
    title: 'Get a menu item',
    description:
      'One menu item with variants, prices, categories, and its modifier groups with every option and price change.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ id: Id }),
    async run(ctx, { id }) {
      const item = await ctx.get<Item>(`/items/${id}`)
      const groups = await Promise.all(
        item.modifierGroupIds.map((g) => ctx.get<ModifierGroup>(`/modifier-groups/${g}`)),
      )
      return {
        id: item.id,
        name: item.name,
        description: item.description,
        taxRateId: item.taxRateId,
        categoryIds: item.categoryIds,
        variants: item.variants.map(variantOut),
        modifierGroups: groups.map(groupOut),
        pictures: item.images.map((i) => ({ url: imageSrc(i, 1024), alt: i.alt })),
        currency: ctx.currency,
      }
    },
  }),

  defineTool({
    name: 'list_modifier_groups',
    title: 'List modifier groups',
    description:
      'Modifier groups (e.g. milk choice, extra shots) with their options and price changes in minor units. Search by name with `q`.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ q: Search.optional(), cursor: Cursor.optional(), limit: Limit }),
    async run(ctx, input) {
      return page(await ctx.get<Page<ModifierGroup>>('/modifier-groups', input), groupOut)
    },
  }),

  defineTool({
    name: 'get_modifier_group',
    title: 'Get a modifier group',
    description:
      'One modifier group with its options, and the menu items it is attached to. Pair with modifier_usage to judge whether the options suit how customers order.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ id: Id }),
    async run(ctx, { id }) {
      const group = await ctx.get<ModifierGroup>(`/modifier-groups/${id}`)
      const items: { id: string; name: string }[] = []
      let cursor: string | undefined
      do {
        const p = await ctx.get<Page<Item>>('/items', { limit: 200, cursor })
        for (const i of p.data)
          if (i.modifierGroupIds.includes(id)) items.push({ id: i.id, name: i.name })
        cursor = p.nextCursor ?? undefined
      } while (cursor && items.length < 200)
      return { ...groupOut(group), currency: ctx.currency, usedBy: items }
    },
  }),

  defineTool({
    name: 'list_stock_levels',
    title: 'List stock levels',
    description: `Inventory counts per store. Search by name with \`q\`: "espresso" finds "Espresso beans (Bourbon)". ${STOCK_NOTE}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      q: Search.optional(),
      storeId: Id.optional(),
      cursor: Cursor.optional(),
      limit: Limit,
    }),
    async run(ctx, input) {
      const p = await ctx.get<Page<StockLevel>>('/stock-levels', input)
      return page(p, (s) => ({
        id: s.id,
        name: s.name,
        storeId: s.storeId,
        onHand: s.onHand,
        unit: s.unit,
        trackStrictly: s.trackStrictly,
      }))
    },
  }),

  defineTool({
    name: 'get_stock_level',
    title: 'Get a stock level',
    description: `One stock level with its recent movements (sales, adjustments, recounts). ${STOCK_NOTE}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ id: Id }),
    async run(ctx, { id }) {
      const level = await ctx.get<StockLevel>(`/stock-levels/${id}`)
      const movements = await ctx.get<Page<StockMovement>>(`/stock-levels/${id}/movements`, {
        limit: 20,
      })
      const tz = ctx.stores.find((s) => s.id === level.storeId)?.timezone ?? 'UTC'
      return {
        id: level.id,
        name: level.name,
        storeId: level.storeId,
        onHand: level.onHand,
        unit: level.unit,
        trackStrictly: level.trackStrictly,
        lastCounted: localTime(level.updatedAt, tz),
        recentMovements: movements.data.map((m) => ({
          delta: m.delta,
          reason: m.reason,
          note: m.note,
          at: localTime(m.createdAt, tz),
        })),
        note: STOCK_NOTE,
      }
    },
  }),

  defineTool({
    name: 'sales_summary',
    title: 'Sales summary',
    description: `Completed sales between two dates (inclusive, store time zone): totals plus rows by day, by item, by payment method, or by discount (each promotion and each manual discount reason, with the orders it was on and what it took off). At most 366 days. ${STORE_HINT}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      storeId: Id.optional(),
      from: LocalDate,
      to: LocalDate,
      groupBy: z.enum(['day', 'item', 'payment_method', 'discount']).default('day'),
    }),
    async run(ctx, input) {
      const store = storeOf(ctx, input.storeId)
      const r = await ctx.get<SalesReport>('/reports/sales', { ...input, storeId: store.id })
      const m = (minor: number) => money(minor, r.currency)
      return {
        store: { id: store.id, name: store.name, timezone: r.timezone },
        from: r.from,
        to: r.to,
        totals: {
          orders: r.totals.orders,
          subtotal: m(r.totals.subtotalMinor),
          discounts: m(r.totals.discountMinor),
          tax: m(r.totals.taxMinor),
          total: m(r.totals.totalMinor),
          tips: m(r.totals.tipMinor),
          refunded: m(r.totals.refundedMinor),
        },
        groupBy: r.groupBy,
        rows: r.rows.map(({ amountMinor, tipMinor, ...row }) => ({
          ...row,
          amount: m(amountMinor),
          ...(tipMinor === undefined ? {} : { tips: m(tipMinor) }),
        })),
      }
    },
  }),

  defineTool({
    name: 'modifier_usage',
    title: 'Modifier usage',
    description: `How often each modifier option was chosen, per item, between two dates (store time zone), from real sales: units sold, count and share per option, and (with modifierGroupId) the group's options never chosen. Use it to judge whether a modifier group is set up well. ${STORE_HINT}`,
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      storeId: Id.optional(),
      from: LocalDate,
      to: LocalDate,
      modifierGroupId: Id.optional(),
    }),
    async run(ctx, input) {
      const store = storeOf(ctx, input.storeId)
      const r = await ctx.get<ModifierUsage>('/reports/modifier-usage', {
        ...input,
        storeId: store.id,
      })
      return { store: { id: store.id, name: store.name, timezone: store.timezone }, ...r }
    },
  }),

  defineTool({
    name: 'list_orders',
    title: 'List orders',
    description:
      'Recent orders and open tabs, newest first, with totals and status. Filter by store, status (OPEN, COMPLETED, VOIDED) or tabs only.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({
      storeId: Id.optional(),
      status: z.enum(['OPEN', 'COMPLETED', 'VOIDED']).optional(),
      isTab: z.boolean().optional(),
      cursor: Cursor.optional(),
      limit: Limit,
    }),
    async run(ctx, input) {
      const p = await ctx.get<Page<Order>>('/orders', input)
      return page(p, (o) => {
        const tz = ctx.stores.find((s) => s.id === o.storeId)?.timezone ?? 'UTC'
        return {
          id: o.id,
          number: o.number,
          storeId: o.storeId,
          status: o.status,
          tab: o.isTab ? o.tabName : null,
          total: money(o.totalMinor, o.currency),
          openedAt: localTime(o.openedAt, tz),
          completedAt: localTime(o.completedAt, tz),
        }
      })
    },
  }),

  defineTool({
    name: 'get_order',
    title: 'Get an order',
    description: 'One order with its lines, modifiers, payments and refunds.',
    scope: READ,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ id: Id }),
    async run(ctx, { id }) {
      const o = await ctx.get<Order>(`/orders/${id}`)
      const tz = ctx.stores.find((s) => s.id === o.storeId)?.timezone ?? 'UTC'
      const m = (minor: number) => money(minor, o.currency)
      return {
        id: o.id,
        number: o.number,
        storeId: o.storeId,
        status: o.status,
        tab: o.isTab ? o.tabName : null,
        note: o.note,
        openedAt: localTime(o.openedAt, tz),
        completedAt: localTime(o.completedAt, tz),
        totals: {
          subtotal: m(o.subtotalMinor),
          discount: m(o.discountMinor),
          tax: m(o.taxMinor),
          total: m(o.totalMinor),
          tip: m(o.tipMinor),
        },
        lines: o.lines.map((l) => ({
          item: l.variantName ? `${l.itemName} (${l.variantName})` : l.itemName,
          quantity: l.quantity,
          modifiers: l.modifiers.map((x) => x.name),
          total: m(l.lineTotalMinor),
          voided: l.voidedAt !== null,
        })),
        payments: o.payments.map((p) => ({
          method: p.method,
          paidWith: p.label,
          status: p.status,
          amount: m(p.amountMinor),
          tip: m(p.tipMinor),
        })),
        refunds: o.refunds.map((r) => ({ amount: m(r.amountMinor), status: r.status })),
      }
    },
  }),
]
