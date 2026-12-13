import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { MinorUnits } from '../money.js'
import { Timestamp } from './common.js'

/** Loyalty points (docs/design/loyalty.md). Rules after the Deloco protocol's `LoyaltyFacet`. */

const Points = z.number().int().min(0).max(1_000_000_000)

export const LoyaltyTier = z
  .object({
    /** From this many completed orders (before the one earning). */
    minOrders: z.number().int().min(1).max(100_000),
    /** 11000 = 1.1×. */
    multiplierBps: z.number().int().min(10_000).max(100_000),
  })
  .meta({ id: 'LoyaltyTier' })
export type LoyaltyTier = z.infer<typeof LoyaltyTier>

const programFields = {
  active: z.boolean(),
  /** Points per 1 whole unit of the currency spent (per $1). */
  pointsPerUnit: z.number().int().min(1).max(1_000_000),
  /** Points per 1 whole unit of discount (200 = 200 points for $1 off). */
  redemptionRate: z.number().int().min(1).max(100_000_000),
  /** Orders under this earn nothing. */
  minimumSpendMinor: MinorUnits.min(0),
  /** The most one order earns, before a welcome bonus. 0: no cap. */
  maxPointsPerOrder: Points,
  /** For whoever referred a customer, on that customer's first qualifying order. */
  referrerBounty: Points,
  /** For a referred customer, on their first qualifying order. */
  refereeWelcome: Points,
  /** Multipliers for regulars, by completed orders. */
  tiers: z.array(LoyaltyTier).max(10),
}

export const LoyaltyProgram = z
  .object({ ...programFields, updatedAt: Timestamp.nullable() })
  .meta({ id: 'LoyaltyProgram' })
export type LoyaltyProgram = z.infer<typeof LoyaltyProgram>

export const UpdateLoyaltyProgram = z
  .object(programFields)
  .partial()
  .refine((p) => !p.tiers || new Set(p.tiers.map((t) => t.minOrders)).size === p.tiers.length, {
    path: ['tiers'],
    message: 'Each tier needs a different number of orders',
  })
  .meta({ id: 'UpdateLoyaltyProgram' })
export type UpdateLoyaltyProgram = z.infer<typeof UpdateLoyaltyProgram>

export const LoyaltyEntryKind = z.enum([
  'EARN',
  'WELCOME',
  'REFERRAL',
  'REDEEM',
  'RETURN',
  'CLAWBACK',
  'ADJUST',
])
export type LoyaltyEntryKind = z.infer<typeof LoyaltyEntryKind>

export const LoyaltyEntry = z
  .object({
    id: Id,
    customerId: Id,
    kind: LoyaltyEntryKind,
    /** Positive when earned, negative when spent or taken back. */
    points: z.number().int(),
    orderId: Id.nullable(),
    /** The order's number, to show. */
    orderNumber: z.string().nullable(),
    discountId: Id.nullable(),
    note: z.string().nullable(),
    actor: z.string(),
    createdAt: Timestamp,
  })
  .meta({ id: 'LoyaltyEntry' })
export type LoyaltyEntry = z.infer<typeof LoyaltyEntry>

export const CustomerLoyalty = z
  .object({
    customerId: Id,
    /** Can be below zero, when a refund took back points already spent. */
    balance: z.number().int(),
    /** Everything earned, less what refunds took back. */
    lifetimePoints: z.number().int(),
    /** Completed orders, not counting ones refunded in full: what tiers count. */
    completedOrders: z.number().int(),
    /** For the next order (10000 = 1×). */
    multiplierBps: z.number().int(),
    entries: z.array(LoyaltyEntry),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'CustomerLoyalty' })
export type CustomerLoyalty = z.infer<typeof CustomerLoyalty>

export const LoyaltyAdjustment = z
  .object({
    id: ClientId.optional(),
    /** Positive to add, negative to take off. */
    points: z
      .number()
      .int()
      .min(-1_000_000_000)
      .max(1_000_000_000)
      .refine((n) => n !== 0, 'Enter a number of points'),
    note: z.string().trim().min(1).max(200),
  })
  .meta({ id: 'LoyaltyAdjustment' })
export type LoyaltyAdjustment = z.infer<typeof LoyaltyAdjustment>

/** Spend the customer's points on an order, as an amount off. */
export const RedeemPoints = z
  .object({
    id: ClientId.optional(),
    expectedVersion: z.number().int().min(1).optional(),
    amountMinor: MinorUnits.min(1),
  })
  .meta({ id: 'RedeemPoints' })
export type RedeemPoints = z.infer<typeof RedeemPoints>
