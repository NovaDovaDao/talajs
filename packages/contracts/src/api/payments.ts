import { z } from 'zod'
import { Id } from '../ids.js'
import { Name, Timestamp } from './common.js'
import { ChannelTheme } from './online.js'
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
    /** The order's language, when it was placed online in one: the page uses it. */
    locale: z.string().nullable(),
    /** The online channel's theme, when the order came from one: the page wears its colors. */
    theme: ChannelTheme.nullable(),
    /** Provider-specific data for paying, e.g. the EIP-712 message to sign. */
    data: z.unknown(),
  })
  .meta({ id: 'CheckoutView' })
export type CheckoutView = z.infer<typeof CheckoutView>

export const SubmitCheckout = z
  .object({ data: z.record(z.string(), z.unknown()) })
  .meta({ id: 'SubmitCheckout' })
export type SubmitCheckout = z.infer<typeof SubmitCheckout>

/**
 * A way the business takes money outside Tala, offered at the register: its own card terminal,
 * a bank transfer, a voucher. Payments of it are recorded as external, and reports tell the
 * types apart. Every business starts with "Card".
 */
export const PaymentTypeMethod = z.enum(['CARD', 'CRYPTO', 'OTHER'])

export const PaymentType = z
  .object({
    id: Id,
    name: z.string(),
    method: PaymentTypeMethod,
    /** The cashier must enter a reference (an approval code, a transfer number). */
    requireReference: z.boolean(),
    /** Order at the register, lowest first. */
    position: z.number().int(),
    /** Settings for the tax-document adapter (e.g. the authority's payment code). */
    fiscal: z.record(z.string(), z.unknown()),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'PaymentType' })
export type PaymentType = z.infer<typeof PaymentType>

export const CreatePaymentType = z
  .object({
    id: Id.optional(),
    name: Name.max(60),
    method: PaymentTypeMethod.default('CARD'),
    requireReference: z.boolean().default(false),
    position: z.number().int().min(0).max(1000).optional(),
    fiscal: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'CreatePaymentType' })
export type CreatePaymentType = z.infer<typeof CreatePaymentType>

export const UpdatePaymentType = z
  .object({
    name: Name.max(60).optional(),
    method: PaymentTypeMethod.optional(),
    requireReference: z.boolean().optional(),
    position: z.number().int().min(0).max(1000).optional(),
    fiscal: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'UpdatePaymentType' })
export type UpdatePaymentType = z.infer<typeof UpdatePaymentType>
