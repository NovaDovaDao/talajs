import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { NonNegativeMinorUnits } from '../money.js'
import { Name, Timestamp } from './common.js'
import { PaymentMethod } from './orders.js'

/**
 * Promotions (docs/design/promotions.md): rules a business sets up, "when these conditions hold,
 * the customer gets this reward". Applied discounts are recorded on the order's lines.
 *
 * v1 promotions depend on how the customer pays ("a free espresso with any order paid in USDC"):
 * they're applied when a payment that covers the whole balance is taken that way, and come off
 * again if that payment fails, is canceled or expires. So every promotion has one `payment`
 * condition for now. More conditions and rewards will be added; a register that doesn't know a
 * kind leaves the promotion alone.
 */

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
  ])
  .meta({ id: 'PromotionReward' })
export type PromotionReward = z.infer<typeof PromotionReward>

export const PromotionStatus = z.enum(['ACTIVE', 'PAUSED'])
export type PromotionStatus = z.infer<typeof PromotionStatus>

export const Promotion = z
  .object({
    id: Id,
    /** Shown on the register, receipts and tax documents: "Free espresso with USDC". */
    name: z.string(),
    conditions: z.array(PromotionCondition),
    reward: PromotionReward,
    /** Applies from (inclusive) and until (exclusive); null for open-ended. */
    startsAt: Timestamp.nullable(),
    endsAt: Timestamp.nullable(),
    /** The stores it applies in; null for all of them. */
    storeIds: z.array(Id).nullable(),
    /** Evaluated highest first when several apply. */
    priority: z.number().int(),
    status: PromotionStatus,
    /** Completed orders it was applied to. */
    redemptions: z.number().int(),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Promotion' })
export type Promotion = z.infer<typeof Promotion>

const Conditions = z
  .array(PromotionCondition)
  .min(1)
  .max(10)
  .refine((c) => c.filter((x) => x.kind === 'payment').length === 1, {
    message: 'A promotion needs exactly one payment condition (how the customer pays)',
  })
  .refine((c) => c.filter((x) => x.kind === 'min_subtotal').length <= 1, {
    message: 'Only one minimum spend',
  })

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
    conditions: Conditions,
    reward: PromotionReward,
    startsAt: Window.startsAt.default(null),
    endsAt: Window.endsAt.default(null),
    storeIds: z.array(Id).min(1).max(100).nullable().default(null),
    priority: z.number().int().min(-1000).max(1000).default(0),
    status: PromotionStatus.default('ACTIVE'),
  })
  .refine(windowOk, windowError)
  .meta({ id: 'CreatePromotion' })
export type CreatePromotion = z.infer<typeof CreatePromotion>

export const UpdatePromotion = z
  .object({
    name: Name.max(100).optional(),
    conditions: Conditions.optional(),
    reward: PromotionReward.optional(),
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
