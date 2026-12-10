import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { NonNegativeMinorUnits } from '../money.js'
import { Name, Timestamp } from './common.js'
import { ExpectedVersion, PaymentMethod } from './orders.js'

/**
 * Promotions (docs/design/promotions.md): rules a business sets up, "when these conditions hold,
 * the customer gets this reward". Applied discounts are recorded on the order's lines.
 *
 * Two triggers:
 * - `AUTOMATIC` promotions apply by themselves. Without a `payment` condition ("10% off pastries",
 *   "a free cookie with three coffees", happy hour) they're worked out again whenever the order's
 *   lines change, until a payment is taken. With one ("a free espresso with any order paid in
 *   USDC") they're applied when a payment covering the whole balance is taken that way, and come
 *   off again if that payment fails, is canceled or expires.
 * - `CODE` promotions apply when their code is entered at the register, and stay until removed.
 *
 * More conditions and rewards will be added; a register that doesn't know a kind leaves the
 * promotion alone.
 */

/** Which lines a condition or reward is about: any line matching any of the lists. */
export const PromotionTarget = z
  .strictObject({
    variantIds: z.array(Id).max(100).optional(),
    itemIds: z.array(Id).max(100).optional(),
    categoryIds: z.array(Id).max(100).optional(),
  })
  .refine(
    (t) =>
      (t.variantIds?.length ?? 0) + (t.itemIds?.length ?? 0) + (t.categoryIds?.length ?? 0) > 0,
    { message: 'Choose at least one item, variant or category' },
  )
  .meta({ id: 'PromotionTarget' })
export type PromotionTarget = z.infer<typeof PromotionTarget>

/** A time of day, `HH:MM` (24-hour). */
export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 15:00')

/** A promo code: letters, digits and dashes, matched without regard to case. */
export const PromoCode = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Use letters, digits, dashes and underscores')
  .transform((c) => c.toUpperCase())

export const PromotionCondition = z
  .discriminatedUnion('kind', [
    z.strictObject({
      /**
       * Paid in full with one payment through this payment module (e.g. `usdc-base`). A module,
       * not just a method: the register shows the reward before the customer pays, which only
       * module checkouts do for now.
       */
      kind: z.literal('payment'),
      method: PaymentMethod,
      provider: z.string().min(1).max(64),
    }),
    z.strictObject({
      /** What the rest of the order comes to, before the reward and tax. */
      kind: z.literal('min_subtotal'),
      minor: NonNegativeMinorUnits,
    }),
    z.strictObject({
      /** At least this many units of the target in the order (not counting the reward). */
      kind: z.literal('contains'),
      target: PromotionTarget,
      quantity: z.number().int().min(1).max(99).default(1),
    }),
    z.strictObject({
      /**
       * Only at these times, in the store's time zone (happy hour). From (inclusive) until
       * (exclusive); an until earlier than the from runs past midnight, and counts as the day it
       * started on.
       */
      kind: z.literal('schedule'),
      /** Days of the week, 0 = Sunday. Leave out for every day. */
      days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
      from: ClockTime,
      to: ClockTime,
    }),
  ])
  .meta({ id: 'PromotionCondition' })
export type PromotionCondition = z.infer<typeof PromotionCondition>

export const PromotionReward = z
  .discriminatedUnion('kind', [
    z.strictObject({
      /**
       * This many of a variant, free: matching lines already in the cart are discounted first
       * (their base price; extras such as oat milk are still charged), otherwise a line is added.
       */
      kind: z.literal('free_item'),
      variantId: Id,
      quantity: z.number().int().min(1).max(10).default(1),
    }),
    z.strictObject({
      /** A percentage off the whole order, or off the target's lines. */
      kind: z.literal('percent_off'),
      bps: z.number().int().min(1).max(10_000),
      target: z.union([z.literal('order'), PromotionTarget]).default('order'),
    }),
    z.strictObject({
      /** An amount off the whole order (never more than the order). */
      kind: z.literal('amount_off'),
      minor: z.number().int().min(1),
      target: z.literal('order').default('order'),
    }),
  ])
  .meta({ id: 'PromotionReward' })
export type PromotionReward = z.infer<typeof PromotionReward>

export const PromotionStatus = z.enum(['ACTIVE', 'PAUSED'])
export type PromotionStatus = z.infer<typeof PromotionStatus>

export const PromotionTrigger = z.enum(['AUTOMATIC', 'CODE'])
export type PromotionTrigger = z.infer<typeof PromotionTrigger>

export const Promotion = z
  .object({
    id: Id,
    /** Shown on the register, receipts and tax documents: "Free espresso with USDC". */
    name: z.string(),
    trigger: PromotionTrigger,
    /** For `CODE` promotions, in capitals. */
    code: z.string().nullable(),
    conditions: z.array(PromotionCondition),
    reward: PromotionReward,
    /** At most this many open or completed orders; null for no limit. */
    maxRedemptions: z.number().int().nullable(),
    /** Applies from (inclusive) and until (exclusive); null for open-ended. */
    startsAt: Timestamp.nullable(),
    endsAt: Timestamp.nullable(),
    /** The stores it applies in; null for all of them. */
    storeIds: z.array(Id).nullable(),
    /** Evaluated highest first when several apply. */
    priority: z.number().int(),
    status: PromotionStatus,
    /** Completed orders it was applied to (not counting ones refunded in full). */
    redemptions: z.number().int(),
    /** What it took off those orders, free items included, in minor units. */
    discountMinor: z.number().int(),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Promotion' })
export type Promotion = z.infer<typeof Promotion>

const Conditions = z
  .array(PromotionCondition)
  .max(10)
  .refine((c) => c.filter((x) => x.kind === 'payment').length <= 1, {
    message: 'Only one payment condition',
  })
  .refine((c) => c.filter((x) => x.kind === 'min_subtotal').length <= 1, {
    message: 'Only one minimum spend',
  })
  .refine((c) => c.filter((x) => x.kind === 'schedule').length <= 1, {
    message: 'Only one schedule',
  })
  .refine((c) => c.every((x) => x.kind !== 'schedule' || x.from !== x.to), {
    message: 'A schedule needs different start and end times',
  })

/**
 * An automatic promotion has at most one payment condition (how the customer pays); a code has
 * none, since it applies when entered.
 */
export function triggerError(
  trigger: PromotionTrigger,
  conditions: PromotionCondition[],
  code: string | null | undefined,
): { path: string[]; message: string } | null {
  const payments = conditions.filter((c) => c.kind === 'payment').length
  if (payments > 1) return { path: ['conditions'], message: 'Only one payment condition' }
  if (trigger === 'CODE' && payments > 0) {
    return { path: ['conditions'], message: "A promo code can't depend on how the customer pays" }
  }
  if (trigger === 'CODE' && !code) return { path: ['code'], message: 'Enter the code' }
  if (trigger === 'AUTOMATIC' && code) {
    return { path: ['code'], message: 'Only promo code promotions have a code' }
  }
  return null
}

const MaxRedemptions = z.number().int().min(1).max(1_000_000).nullable()

const Window = {
  startsAt: z.iso.datetime({ offset: true }).nullable(),
  endsAt: z.iso.datetime({ offset: true }).nullable(),
}
const windowOk = (p: {
  startsAt?: string | null | undefined
  endsAt?: string | null | undefined
}) => !p.startsAt || !p.endsAt || new Date(p.endsAt) > new Date(p.startsAt)
const windowError = { path: ['endsAt'], message: 'The end must be after the start' }

export const CreatePromotion = z
  .object({
    id: ClientId.optional(),
    name: Name.max(100),
    trigger: PromotionTrigger.default('AUTOMATIC'),
    code: PromoCode.nullable().default(null),
    conditions: Conditions.default([]),
    reward: PromotionReward,
    maxRedemptions: MaxRedemptions.default(null),
    startsAt: Window.startsAt.default(null),
    endsAt: Window.endsAt.default(null),
    storeIds: z.array(Id).min(1).max(100).nullable().default(null),
    priority: z.number().int().min(-1000).max(1000).default(0),
    status: PromotionStatus.default('ACTIVE'),
  })
  .refine(windowOk, windowError)
  .superRefine((p, ctx) => {
    const error = triggerError(p.trigger, p.conditions, p.code)
    if (error) ctx.addIssue({ code: 'custom', ...error })
  })
  .meta({ id: 'CreatePromotion' })
export type CreatePromotion = z.infer<typeof CreatePromotion>

export const UpdatePromotion = z
  .object({
    name: Name.max(100).optional(),
    code: PromoCode.optional(),
    conditions: Conditions.optional(),
    reward: PromotionReward.optional(),
    maxRedemptions: MaxRedemptions.optional(),
    startsAt: Window.startsAt.optional(),
    endsAt: Window.endsAt.optional(),
    storeIds: z.array(Id).min(1).max(100).nullable().optional(),
    priority: z.number().int().min(-1000).max(1000).optional(),
    status: PromotionStatus.optional(),
  })
  .refine(windowOk, windowError)
  .meta({ id: 'UpdatePromotion' })
export type UpdatePromotion = z.infer<typeof UpdatePromotion>

// ── paying ──────────────────────────────────────────────────────────────────

/** What paying a certain way would do to an order, before any payment is taken. */
export const PaymentPreviewRequest = z
  .object({
    method: PaymentMethod,
    provider: z.string().min(1).max(64).optional(),
  })
  .meta({ id: 'PaymentPreviewRequest' })
export type PaymentPreviewRequest = z.infer<typeof PaymentPreviewRequest>

export const PaymentPreview = z
  .object({
    /** Promotions that apply when the whole balance is paid this way, in one payment. */
    promotions: z.array(z.object({ id: Id, name: z.string(), discountMinor: z.number().int() })),
    /** The order's total and balance if paid this way in full. */
    totalMinor: z.number().int(),
    balanceDueMinor: z.number().int(),
  })
  .meta({ id: 'PaymentPreview' })
export type PaymentPreview = z.infer<typeof PaymentPreview>

// ── codes ───────────────────────────────────────────────────────────────────

export const ApplyCode = z
  .object({
    expectedVersion: ExpectedVersion,
    code: z.string().trim().min(1).max(32),
  })
  .meta({ id: 'ApplyCode' })
export type ApplyCode = z.infer<typeof ApplyCode>
