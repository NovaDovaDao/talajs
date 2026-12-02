import { z } from 'zod'
import { Timestamp } from './common.js'
import { PaymentMethod, PaymentStatus } from './orders.js'

/**
 * A payment module: one configured provider (e.g. `usdc-base`) and its state in this business.
 * `details` are provider-specific and never contain secrets.
 */
export const PaymentModuleStatus = z.enum(['NOT_SET_UP', 'READY', 'NEEDS_FUNDS', 'DISABLED'])
export type PaymentModuleStatus = z.infer<typeof PaymentModuleStatus>

export const PaymentModule = z
  .object({
    provider: z.string(),
    label: z.string(),
    methods: z.array(PaymentMethod),
    status: PaymentModuleStatus,
    /** What to do when it isn't ready, e.g. "Send ETH on Base to 0x… for gas". */
    message: z.string().nullable(),
    /** Can take payments now. */
    available: z.boolean(),
    details: z.record(z.string(), z.unknown()),
    /** Shown under the register's QR code. */
    checkoutHint: z.string().nullable(),
    /** Refunds are made in the provider's own dashboard; Tala only records them. */
    refundsAtProvider: z.boolean(),
  })
  .meta({ id: 'PaymentModule' })
export type PaymentModule = z.infer<typeof PaymentModule>

export const SetupPaymentModule = z
  .object({ settings: z.record(z.string(), z.unknown()) })
  .meta({ id: 'SetupPaymentModule' })
export type SetupPaymentModule = z.infer<typeof SetupPaymentModule>

export const PaymentModuleAction = z
  .object({ input: z.record(z.string(), z.unknown()).default({}) })
  .meta({ id: 'PaymentModuleAction' })
export type PaymentModuleAction = z.infer<typeof PaymentModuleAction>

/** What the customer's checkout page shows and needs (public, by checkout token). */
export const CheckoutView = z
  .object({
    businessName: z.string(),
    provider: z.string(),
    method: PaymentMethod,
    status: PaymentStatus,
    /** The price plus the tip, what the customer pays. */
    totalMinor: z.number().int(),
    currency: z.string(),
    expiresAt: Timestamp.nullable(),
    /** Provider-specific data for paying, e.g. the EIP-712 message to sign. */
    data: z.unknown(),
  })
  .meta({ id: 'CheckoutView' })
export type CheckoutView = z.infer<typeof CheckoutView>

export const SubmitCheckout = z
  .object({ data: z.record(z.string(), z.unknown()) })
  .meta({ id: 'SubmitCheckout' })
export type SubmitCheckout = z.infer<typeof SubmitCheckout>
