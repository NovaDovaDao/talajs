import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { Email, Name, Timestamp } from './common.js'

/** Online ordering (docs/design/online-ordering.md): channels and the public shop API. */

// ── store settings ──────────────────────────────────────────────────────────

const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')

export const OnlineHours = z
  .array(
    z
      .object({ day: z.number().int().min(0).max(6), from: ClockTime, until: ClockTime })
      .refine((h) => h.until > h.from, { path: ['until'], message: 'Must be after the start' }),
  )
  .max(28)
  .meta({ id: 'OnlineHours' })
export type OnlineHours = z.infer<typeof OnlineHours>

/** On `Store`. */
export const storeOnlineFields = {
  /** Takes online orders now: the pause switch. */
  onlineOrders: z.boolean(),
  /** When online orders can be picked up, in the store's time zone (0 = Sunday). */
  onlineHours: OnlineHours,
  /** "As soon as possible" is ready this long after payment. */
  onlinePrepMinutes: z.number().int(),
  /** Later-today pickup times are offered on this step. */
  onlineSlotMinutes: z.number().int(),
}

/** On `UpdateStore`. */
export const updateStoreOnlineFields = {
  onlineOrders: z.boolean().optional(),
  onlineHours: OnlineHours.optional(),
  onlinePrepMinutes: z.number().int().min(0).max(240).optional(),
  onlineSlotMinutes: z.number().int().min(5).max(120).optional(),
}

// ── channels ────────────────────────────────────────────────────────────────

export const Channel = z
  .object({
    id: Id,
    name: z.string(),
    /** Public by design: it reads the channel's menu and places orders on it. */
    publishableKey: z.string(),
    /** Sells every item the store sells. */
    allItems: z.boolean(),
    /** The allow list, when not `allItems`. */
    itemIds: z.array(Id),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Channel' })
export type Channel = z.infer<typeof Channel>

export const CreateChannel = z
  .object({
    id: Id.optional(),
    name: Name.max(100),
    allItems: z.boolean().default(false),
    itemIds: z.array(Id).max(5000).default([]),
  })
  .meta({ id: 'CreateChannel' })
export type CreateChannel = z.infer<typeof CreateChannel>

/** `itemIds`, when given, replaces the allow list. */
export const UpdateChannel = z
  .object({
    name: Name.max(100).optional(),
    allItems: z.boolean().optional(),
    itemIds: z.array(Id).max(5000).optional(),
  })
  .meta({ id: 'UpdateChannel' })
export type UpdateChannel = z.infer<typeof UpdateChannel>

// ── the public shop API ─────────────────────────────────────────────────────

export const OrderFulfillment = z.enum([
  'AWAITING_PAYMENT',
  'PAID',
  'READY',
  'PICKED_UP',
  'CANCELED',
])
export type OrderFulfillment = z.infer<typeof OrderFulfillment>

export const ShopPaymentOption = z
  .object({
    provider: z.string(),
    /** "USDC on Base". */
    label: z.string(),
    /** "Pay from your wallet app". */
    hint: z.string().nullable(),
  })
  .meta({ id: 'ShopPaymentOption' })
export type ShopPaymentOption = z.infer<typeof ShopPaymentOption>

const ShopModifier = z.object({ id: Id, name: z.string(), priceDeltaMinor: z.number().int() })

export const ShopMenu = z
  .object({
    store: z.object({
      id: Id,
      name: z.string(),
      slug: z.string(),
      currency: z.string(),
      timezone: z.string(),
      pricesIncludeTax: z.boolean(),
    }),
    business: z.object({ name: z.string() }),
    /** Something can be ordered now (as soon as possible or for later today). */
    accepting: z.boolean(),
    /** Why not, when not accepting: "We're not taking online orders right now." */
    message: z.string().nullable(),
    /** As soon as possible is possible now. */
    asap: z.boolean(),
    /** About how long as soon as possible takes. */
    prepMinutes: z.number().int(),
    /** Pickup times left today. */
    slots: z.array(Timestamp),
    payments: z.array(ShopPaymentOption),
    categories: z.array(z.object({ id: Id, name: z.string() })),
    modifierGroups: z.array(
      z.object({
        id: Id,
        name: z.string(),
        minSelect: z.number().int(),
        maxSelect: z.number().int(),
        modifiers: z.array(ShopModifier),
      }),
    ),
    items: z.array(
      z.object({
        id: Id,
        name: z.string(),
        description: z.string().nullable(),
        categoryIds: z.array(Id),
        modifierGroupIds: z.array(Id),
        image: z.object({ url: z.string(), alt: z.string().nullable() }).nullable(),
        variants: z.array(z.object({ id: Id, name: z.string(), priceMinor: z.number().int() })),
      }),
    ),
  })
  .meta({ id: 'ShopMenu' })
export type ShopMenu = z.infer<typeof ShopMenu>

export const ShopLine = z
  .strictObject({
    variantId: Id,
    quantity: z.number().int().min(1).max(50),
    modifierIds: z.array(Id).max(50).default([]),
    note: z.string().trim().min(1).max(200).optional(),
  })
  .meta({ id: 'ShopLine' })

export const PlaceOnlineOrder = z
  .object({
    id: ClientId.optional(),
    storeId: Id,
    lines: z.array(ShopLine).min(1).max(50),
    contact: z.object({
      email: Email,
      name: z.string().trim().min(1).max(200).optional(),
      phone: z.string().trim().min(3).max(32).optional(),
    }),
    /** Null: as soon as possible. Otherwise one of the menu's `slots`. */
    pickupAt: Timestamp.nullable().default(null),
    marketingOptIn: z.boolean().default(false),
  })
  .meta({ id: 'PlaceOnlineOrder' })
export type PlaceOnlineOrder = z.infer<typeof PlaceOnlineOrder>

/** An online order as its customer sees it. */
export const ShopOrder = z
  .object({
    id: Id,
    number: z.string(),
    statusToken: z.string(),
    statusUrl: z.string(),
    fulfillment: OrderFulfillment,
    store: z.object({ name: z.string(), timezone: z.string() }),
    business: z.object({ name: z.string() }),
    currency: z.string(),
    lines: z.array(
      z.object({
        name: z.string(),
        quantity: z.number().int(),
        modifiers: z.array(z.string()),
        totalMinor: z.number().int(),
      }),
    ),
    discountMinor: z.number().int(),
    taxMinor: z.number().int(),
    totalMinor: z.number().int(),
    pricesIncludeTax: z.boolean(),
    paidMinor: z.number().int(),
    balanceDueMinor: z.number().int(),
    /** Null: as soon as possible. */
    pickupAt: Timestamp.nullable(),
    /** When an unpaid order is canceled. */
    paymentDueAt: Timestamp,
    paidAt: Timestamp.nullable(),
    readyAt: Timestamp.nullable(),
    contactName: z.string().nullable(),
    /** The checkout under way, to go back to. */
    checkoutUrl: z.string().nullable(),
    /** Ways to pay, while it's awaiting payment. */
    payments: z.array(ShopPaymentOption),
    /** Why it was canceled. */
    canceledReason: z.string().nullable(),
    placedAt: Timestamp,
  })
  .meta({ id: 'ShopOrder' })
export type ShopOrder = z.infer<typeof ShopOrder>

export const PayOnlineOrder = z
  .object({ provider: z.string().min(1).max(64) })
  .meta({ id: 'PayOnlineOrder' })
export type PayOnlineOrder = z.infer<typeof PayOnlineOrder>

export const ShopCheckout = z
  .object({
    /** Where the customer pays. Null when there's nothing left to pay. */
    checkoutUrl: z.string().nullable(),
    order: ShopOrder,
  })
  .meta({ id: 'ShopCheckout' })
export type ShopCheckout = z.infer<typeof ShopCheckout>

// ── staff actions ───────────────────────────────────────────────────────────

export const OnlineOrderAction = z
  .object({ expectedVersion: z.number().int().min(1).optional() })
  .meta({ id: 'OnlineOrderAction' })

export const CancelOnlineOrder = z
  .object({
    expectedVersion: z.number().int().min(1).optional(),
    /** Told to the customer: "We ran out of oat milk." */
    reason: z.string().trim().min(1).max(300),
  })
  .meta({ id: 'CancelOnlineOrder' })
export type CancelOnlineOrder = z.infer<typeof CancelOnlineOrder>
