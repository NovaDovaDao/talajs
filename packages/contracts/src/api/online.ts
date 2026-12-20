import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { Email, Locale, Name, Timestamp } from './common.js'

/**
 * Online ordering (docs/design/online-ordering.md, online-ordering-2.md): channels and the public
 * shop API.
 */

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
  /** Later pickup times are offered on this step. */
  onlineSlotMinutes: z.number().int(),
  /** Later days offered for pickup. 0: today only. */
  onlineDaysAhead: z.number().int(),
  /** Tips offered online, as percentages. Empty: no tip step. */
  onlineTipPercents: z.array(z.number().int()),
}

/** On `UpdateStore`. */
export const updateStoreOnlineFields = {
  onlineOrders: z.boolean().optional(),
  onlineHours: OnlineHours.optional(),
  onlinePrepMinutes: z.number().int().min(0).max(240).optional(),
  onlineSlotMinutes: z.number().int().min(5).max(120).optional(),
  onlineDaysAhead: z.number().int().min(0).max(14).optional(),
  onlineTipPercents: z
    .array(z.number().int().min(1).max(100))
    .max(3)
    .refine((p) => new Set(p).size === p.length, 'Each tip needs a different percentage')
    .optional(),
}

// ── channels ────────────────────────────────────────────────────────────────

const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a color like #1f6f4a')

/** How `<tala-shop>` looks on a channel. Missing values keep the widget's defaults. */
export const ChannelTheme = z
  .strictObject({
    /** Buttons and the bag. */
    accent: Color.optional(),
    /** Text on the accent color. */
    accentText: Color.optional(),
    /** The panel's background. */
    surface: Color.optional(),
    text: Color.optional(),
    /** Corner radius in pixels. */
    radius: z.number().int().min(0).max(32).optional(),
    /**
     * How the shop's bag shows `logoUrl`: `contain` (default) shows all of it, inset on the
     * accent color; `circle` fills the round bag, for a logo made to be cropped to a circle.
     */
    logoShape: z.enum(['circle', 'contain']).optional(),
  })
  .meta({ id: 'ChannelTheme' })
export type ChannelTheme = z.infer<typeof ChannelTheme>

const HttpsUrl = z.url({ protocol: /^https$/, error: 'Use an https:// address' }).max(2000)
const SiteUrl = z
  .url({ protocol: /^https?$/, error: 'Use the address of the website, starting with https://' })
  .max(2000)

const brandingFields = {
  /** What customers see. Null: the business's name. */
  displayName: z.string().trim().min(1).max(100).nullable(),
  theme: ChannelTheme,
  /** A square-ish picture, hosted anywhere over https. */
  logoUrl: HttpsUrl.nullable(),
  /** The website the channel lives on. Sign-in emails link back to it. */
  siteUrl: SiteUrl.nullable(),
}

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
    displayName: z.string().nullable(),
    theme: ChannelTheme,
    logoUrl: z.string().nullable(),
    siteUrl: z.string().nullable(),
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
    displayName: brandingFields.displayName.default(null),
    theme: ChannelTheme.default({}),
    logoUrl: brandingFields.logoUrl.default(null),
    siteUrl: brandingFields.siteUrl.default(null),
  })
  .meta({ id: 'CreateChannel' })
export type CreateChannel = z.infer<typeof CreateChannel>

/** `itemIds`, when given, replaces the allow list. */
export const UpdateChannel = z
  .object({
    name: Name.max(100).optional(),
    allItems: z.boolean().optional(),
    itemIds: z.array(Id).max(5000).optional(),
    displayName: brandingFields.displayName.optional(),
    theme: ChannelTheme.optional(),
    logoUrl: brandingFields.logoUrl.optional(),
    siteUrl: brandingFields.siteUrl.optional(),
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
    /** The channel's branding, for the storefront. */
    channel: z.object({
      /** The display name, or the business's name. */
      name: z.string(),
      /**
       * What the shop's header shows: the display name alone when set; otherwise the business's
       * name, followed by the store's name when the business has more than one store.
       */
      title: z.string(),
      theme: ChannelTheme,
      logoUrl: z.string().nullable(),
    }),
    /** Something can be ordered now (as soon as possible or for a later time). */
    accepting: z.boolean(),
    /** Why not, when not accepting: "We're not taking online orders right now." */
    message: z.string().nullable(),
    /** `message`'s key in the shop's message catalog, to show it in the customer's language. */
    messageCode: z.string().nullable(),
    /** As soon as possible is possible now. */
    asap: z.boolean(),
    /** About how long as soon as possible takes. */
    prepMinutes: z.number().int(),
    /** Pickup times left today. */
    slots: z.array(Timestamp),
    /** Today and each later day with pickup times (today first, when it has any). */
    days: z.array(z.object({ date: z.iso.date(), slots: z.array(Timestamp) })),
    payments: z.array(ShopPaymentOption),
    /** Tips offered at checkout, as percentages. Empty: don't ask. */
    tipPercents: z.array(z.number().int()),
    /** Points can be spent online (signed in): how many make 1 whole unit of discount. */
    loyalty: z.object({ redemptionRate: z.number().int() }).nullable(),
    /** Customers can sign in (the server sends sign-in codes). */
    accounts: z.boolean(),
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
    /** Null: as soon as possible. Otherwise one of the menu's pickup times, on any of its `days`. */
    pickupAt: Timestamp.nullable().default(null),
    marketingOptIn: z.boolean().default(false),
    /** The customer's language (BCP 47): the order's emails and pages use it. */
    locale: Locale.optional(),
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
    /** Codes, points and promotions on the order. Codes and points can be removed. */
    discounts: z.array(
      z.object({
        id: Id,
        label: z.string(),
        /** The promo code, for a code's discount. */
        code: z.string().nullable(),
        kind: z.enum(['code', 'points', 'promotion']),
        amountMinor: z.number().int(),
      }),
    ),
    discountMinor: z.number().int(),
    taxMinor: z.number().int(),
    totalMinor: z.number().int(),
    pricesIncludeTax: z.boolean(),
    /** Tips on successful payments. */
    tipMinor: z.number().int(),
    paidMinor: z.number().int(),
    balanceDueMinor: z.number().int(),
    /** Null: as soon as possible. */
    pickupAt: Timestamp.nullable(),
    /** When an unpaid order is canceled. */
    paymentDueAt: Timestamp,
    paidAt: Timestamp.nullable(),
    readyAt: Timestamp.nullable(),
    contactName: z.string().nullable(),
    /** The language it was placed in; its emails and pages use it. */
    locale: z.string().nullable(),
    /** The channel's theme: the order's status page wears its colors. */
    theme: ChannelTheme.nullable(),
    /** The checkout under way, to go back to. */
    checkoutUrl: z.string().nullable(),
    /** Ways to pay, while it's awaiting payment. */
    payments: z.array(ShopPaymentOption),
    /** Tips offered, as percentages, while it's awaiting payment. */
    tipPercents: z.array(z.number().int()),
    /** Why it was canceled. */
    canceledReason: z.string().nullable(),
    placedAt: Timestamp,
  })
  .meta({ id: 'ShopOrder' })
export type ShopOrder = z.infer<typeof ShopOrder>

export const PayOnlineOrder = z
  .object({
    provider: z.string().min(1).max(64),
    /** Charged on top of what's left to pay. Only when the store asks for tips online. */
    tipMinor: z.number().int().min(0).max(100_000_000).default(0),
  })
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

export const ShopApplyCode = z
  .object({ code: z.string().trim().min(1).max(32) })
  .meta({ id: 'ShopApplyCode' })
export type ShopApplyCode = z.infer<typeof ShopApplyCode>

/** Signed in as the order's customer. */
export const ShopRedeemPoints = z
  .object({
    /** The discount wanted: points are taken at the business's redemption rate. */
    amountMinor: z.number().int().min(1).max(100_000_000),
  })
  .meta({ id: 'ShopRedeemPoints' })
export type ShopRedeemPoints = z.infer<typeof ShopRedeemPoints>

// ── shop customers ──────────────────────────────────────────────────────────

export const ShopSignIn = z
  .object({
    email: Email,
    /** The language to send the code in (BCP 47). */
    locale: Locale.optional(),
  })
  .meta({ id: 'ShopSignIn' })
export type ShopSignIn = z.infer<typeof ShopSignIn>

export const ShopVerifySignIn = z
  .object({
    email: Email,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6-digit code'),
  })
  .meta({ id: 'ShopVerifySignIn' })
export type ShopVerifySignIn = z.infer<typeof ShopVerifySignIn>

export const ShopCustomer = z
  .object({
    email: z.string(),
    name: z.string().nullable(),
    phone: z.string().nullable(),
    marketingOptIn: z.boolean(),
    /** The points balance, when the business has loyalty points on. */
    points: z.number().int().nullable(),
  })
  .meta({ id: 'ShopCustomer' })
export type ShopCustomer = z.infer<typeof ShopCustomer>

export const ShopSession = z
  .object({
    /** Send it as `x-tala-customer`. Keep it like a password. */
    token: z.string(),
    expiresAt: Timestamp,
    customer: ShopCustomer,
  })
  .meta({ id: 'ShopSession' })
export type ShopSession = z.infer<typeof ShopSession>

export const UpdateShopCustomer = z
  .object({
    name: z.string().trim().min(1).max(200).nullable().optional(),
    phone: z.string().trim().min(3).max(32).nullable().optional(),
    marketingOptIn: z.boolean().optional(),
  })
  .meta({ id: 'UpdateShopCustomer' })
export type UpdateShopCustomer = z.infer<typeof UpdateShopCustomer>

/** A past online order, with what's needed to order it again. */
export const ShopPastOrder = z
  .object({
    number: z.string(),
    statusToken: z.string(),
    statusUrl: z.string(),
    fulfillment: OrderFulfillment,
    store: z.object({ id: Id, name: z.string() }),
    currency: z.string(),
    totalMinor: z.number().int(),
    placedAt: Timestamp,
    pickupAt: Timestamp.nullable(),
    lines: z.array(
      z.object({
        name: z.string(),
        variantId: Id,
        quantity: z.number().int(),
        modifierIds: z.array(Id),
        modifiers: z.array(z.string()),
        note: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'ShopPastOrder' })
export type ShopPastOrder = z.infer<typeof ShopPastOrder>

export const ShopPastOrders = z
  .object({ orders: z.array(ShopPastOrder), nextCursor: z.string().nullable() })
  .meta({ id: 'ShopPastOrders' })
export type ShopPastOrders = z.infer<typeof ShopPastOrders>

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
