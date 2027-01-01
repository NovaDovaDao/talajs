import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { MinorUnits, NonNegativeMinorUnits } from '../money.js'
import { Cursor, Name, Timestamp } from './common.js'
import { FiscalDocument, FiscalDocumentStatus } from './fiscal.js'
import { OrderFulfillment } from './online.js'

/**
 * Orders and tabs (docs/PLAN.md §5).
 *
 * - An order is `OPEN` while it's being built: a cart, or a tab (`isTab`) that stays open while
 *   lines are added. It ends `COMPLETED` (fully paid) or `VOIDED` (abandoned before payment).
 * - Lines snapshot the item name, variant, price, modifiers and tax rate when they're added, so
 *   later catalog edits never change an order.
 * - Stock is taken when a line is added (the drink has been poured) and put back when a line or
 *   the order is voided.
 * - Every change bumps `version`. Send it back as `expectedVersion` to make an edit conditional,
 *   e.g. when the same tab is open on two registers.
 * - Client-supplied ids make creates retry-safe: repeating a create with an id that already exists
 *   returns the current order instead of creating a second one.
 */

export const OrderStatus = z.enum(['OPEN', 'COMPLETED', 'VOIDED'])
export type OrderStatus = z.infer<typeof OrderStatus>

export const OrderSource = z.enum(['POS', 'ONLINE', 'ADMIN'])
export type OrderSource = z.infer<typeof OrderSource>

export const PaymentMethod = z.enum(['CASH', 'CARD', 'CRYPTO', 'OTHER'])

/** `payment.provider` for payments taken outside Tala (e.g. a standalone card terminal). Reserved. */
export const EXTERNAL_PROVIDER = 'external'
export type PaymentMethod = z.infer<typeof PaymentMethod>

export const PaymentStatus = z.enum(['PENDING', 'SUCCESS', 'FAILED', 'CANCELED'])
export type PaymentStatus = z.infer<typeof PaymentStatus>

// ── responses ───────────────────────────────────────────────────────────────

export const OrderLineModifier = z
  .object({
    id: Id,
    modifierId: Id.nullable(),
    groupName: z.string(),
    name: z.string(),
    priceDeltaMinor: z.number().int(),
  })
  .meta({ id: 'OrderLineModifier' })
export type OrderLineModifier = z.infer<typeof OrderLineModifier>

export const OrderLine = z
  .object({
    id: Id,
    /** Null for custom (open-price) lines. */
    variantId: Id.nullable(),
    itemName: z.string(),
    variantName: z.string().nullable(),
    unitPriceMinor: z.number().int(),
    quantity: z.number().int(),
    taxRateBps: z.number().int(),
    modifiersTotalMinor: z.number().int(),
    /** `(unitPrice + modifiers) × quantity`. Kept on voided lines, which count as zero. */
    lineTotalMinor: z.number().int(),
    /** Discounts on the line (see the order's `discounts`); 0 on voided lines. */
    discountMinor: z.number().int(),
    note: z.string().nullable(),
    modifiers: z.array(OrderLineModifier),
    addedAt: Timestamp,
    addedBy: z.string(),
    voidedAt: Timestamp.nullable(),
    voidedBy: z.string().nullable(),
    voidReason: z.string().nullable(),
  })
  .meta({ id: 'OrderLine' })
export type OrderLine = z.infer<typeof OrderLine>

/** `LOYALTY`: the customer's points, spent on the whole order (docs/design/loyalty.md). */
export const DiscountSource = z.enum(['PROMOTION', 'MANUAL', 'LOYALTY'])
export type DiscountSource = z.infer<typeof DiscountSource>

export const DiscountKind = z.enum(['AMOUNT', 'PERCENT'])
export type DiscountKind = z.infer<typeof DiscountKind>

/** A discount on an order line, or on the whole order (docs/design/promotions.md). */
export const OrderDiscount = z
  .object({
    id: Id,
    /** Null for the whole order: it's shared over the lines in proportion to their amounts. */
    lineId: Id.nullable(),
    source: DiscountSource,
    promotionId: Id.nullable(),
    /** The promo code as entered (in capitals), for discounts from a code. */
    code: z.string().nullable(),
    /** The payment it depends on: it comes off if that payment doesn't go through. */
    paymentId: Id.nullable(),
    /** The promotion's name when it was applied, or the reason for a manual discount. */
    label: z.string(),
    kind: DiscountKind,
    /** Minor units for `AMOUNT`; basis points (1000 = 10%) for `PERCENT`. */
    value: z.number().int(),
    /** What it comes to now. */
    amountMinor: z.number().int(),
    /** The line was added by this discount (a free item), and goes with it. */
    addedLine: z.boolean(),
    appliedBy: z.string(),
    /** Who approved it, when it was over the staff limit: `staff:<id>` of a manager. */
    approvedBy: z.string().nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'OrderDiscount' })
export type OrderDiscount = z.infer<typeof OrderDiscount>

export const Payment = z
  .object({
    id: Id,
    orderId: Id,
    method: PaymentMethod,
    provider: z.string().nullable(),
    status: PaymentStatus,
    amountMinor: z.number().int(),
    tipMinor: z.number().int(),
    currency: z.string(),
    externalId: z.string().nullable(),
    asset: z.string().nullable(),
    failureReason: z.string().nullable(),
    /**
     * For payments the customer completes (a QR code or link): the token for the checkout page.
     * Prefer `checkoutUrl`, which is the whole link.
     */
    checkoutToken: z.string().nullable(),
    /**
     * The customer's checkout page for this payment (the deployment's `checkout.url` plus the
     * token). Show it as a QR code or send it as a link while the payment is `PENDING`.
     */
    checkoutUrl: z.string().nullable(),
    /** An unpaid checkout is canceled after this. */
    expiresAt: Timestamp.nullable(),
    /** Who paid, when the provider reports it (e.g. a wallet address). */
    payer: z.string().nullable(),
    /** For payments charged outside Tala (`provider: "external"`): the terminal's reference. */
    reference: z.string().nullable(),
    /** The business's payment type it was taken as (its card terminal, a transfer). */
    paymentTypeId: Id.nullable(),
    /** How to show it: "Cash", the payment type's name, or the payment module's label. */
    label: z.string(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Payment' })
export type Payment = z.infer<typeof Payment>

export const RefundStatus = z.enum(['PENDING', 'SUCCESS', 'FAILED'])
export type RefundStatus = z.infer<typeof RefundStatus>

export const Refund = z
  .object({
    id: Id,
    paymentId: Id,
    amountMinor: z.number().int(),
    currency: z.string(),
    reason: z.string(),
    status: RefundStatus,
    externalId: z.string().nullable(),
    /** Why it failed, e.g. not enough funds in the refund wallet: add funds and try again. */
    failureReason: z.string().nullable(),
    /** Lines being refunded, for reporting and restock. */
    lineIds: z.array(Id),
    restock: z.boolean(),
    actor: z.string(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Refund' })
export type Refund = z.infer<typeof Refund>

const orderFields = {
  id: Id,
  storeId: Id,
  terminalId: Id.nullable(),
  customerId: Id.nullable(),
  staffProfileId: Id.nullable(),
  /** Display number, unique per store. The id is the identity. */
  number: z.string(),
  status: OrderStatus,
  source: OrderSource,
  isTab: z.boolean(),
  tabName: z.string().nullable(),
  /** The table it's at (docs/design/tables.md); null for bar tabs and counter sales. */
  tableId: Id.nullable(),
  tableName: z.string().nullable(),
  /** A tab merged into another: voided, its lines now on that tab. */
  mergedIntoId: Id.nullable(),
  note: z.string().nullable(),
  currency: z.string(),
  /** Prices are gross, with tax inside (VAT-style), as the store was set when the order opened. */
  pricesIncludeTax: z.boolean(),
  /** A business invoice's buyer (tax details); null for a consumer sale. */
  taxProfileId: Id.nullable(),
  /** Online orders (docs/design/online-ordering.md): the channel it came from. */
  channelId: Id.nullable(),
  /** Online orders only: awaiting payment, paid, ready, picked up or canceled. */
  fulfillment: OrderFulfillment.nullable(),
  /** Null: as soon as possible (online orders). */
  pickupAt: Timestamp.nullable(),
  /** When an unpaid online order is canceled. */
  paymentDueAt: Timestamp.nullable(),
  paidAt: Timestamp.nullable(),
  readyAt: Timestamp.nullable(),
  contactEmail: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  /** An online order's language (BCP 47), as its customer ordered. */
  locale: z.string().nullable(),
  /** The customer's status page for an online order. */
  statusUrl: z.string().nullable(),
  /** Net of tax, after discounts; `subtotalMinor + taxMinor === totalMinor`. */
  subtotalMinor: z.number().int(),
  /** Discounts on the lines, in the same terms as prices; already taken off the total. */
  discountMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  /** Tips taken with successful payments, on top of the total. */
  tipMinor: z.number().int(),
  /** Successful payments towards the total (tips excluded), less successful refunds. */
  paidMinor: z.number().int(),
  refundedMinor: z.number().int(),
  /** What's left to pay on an open order; always 0 once completed or voided. */
  balanceDueMinor: z.number().int(),
  receiptSentAt: Timestamp.nullable(),
  version: z.number().int(),
  openedAt: Timestamp,
  openedBy: z.string(),
  completedAt: Timestamp.nullable(),
  completedBy: z.string().nullable(),
  voidedAt: Timestamp.nullable(),
  voidedBy: z.string().nullable(),
  voidReason: z.string().nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
}

/** The customer on an order, with their points balance. */
export const OrderCustomer = z
  .object({
    id: Id,
    name: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    /** Points balance now (it can be below zero after a refund). */
    loyaltyPoints: z.number().int(),
  })
  .meta({ id: 'OrderCustomer' })
export type OrderCustomer = z.infer<typeof OrderCustomer>

/** An order without its lines and payments, as returned by lists. */
export const OrderHeader = z.object(orderFields).meta({ id: 'OrderHeader' })
export type OrderHeader = z.infer<typeof OrderHeader>

export const Order = z
  .object({
    ...orderFields,
    lines: z.array(OrderLine),
    payments: z.array(Payment),
    refunds: z.array(Refund),
    /** Discounts in effect, by line. */
    discounts: z.array(OrderDiscount),
    /** The sale's current tax document, when the business issues them. */
    fiscal: FiscalDocument.nullable(),
    /**
     * The page where the customer downloads the sale's tax document, with no sign-in: show `url` as
     * a QR code or give it as a link. Whoever has it has the document, so don't log it. `language`
     * (BCP 47) is the document's own. Null without a tax document, and for sales from before the page
     * (`POST /orders/{id}/document-link` makes their link).
     */
    documentPage: z.object({ url: z.url(), language: z.string() }).nullable(),
    customer: OrderCustomer.nullable(),
    /**
     * Loyalty points on this order, once it has any: `earned` (net of refunds, welcome bonus
     * included) and `redeemed` (spent on it).
     */
    loyalty: z.object({ earned: z.number().int(), redeemed: z.number().int() }).nullable(),
  })
  .meta({ id: 'Order' })
export type Order = z.infer<typeof Order>

// ── requests ────────────────────────────────────────────────────────────────

const Quantity = z.number().int().min(1).max(999)
const LineNote = z.string().trim().min(1).max(500)
const Reason = z.string().trim().min(1).max(500)
const TabName = z.string().trim().min(1).max(100)
/** Make the change only if the order is still at this version; otherwise 409 `version_conflict`. */
export const ExpectedVersion = z.number().int().min(1).optional()

export const AddCatalogLine = z
  .strictObject({
    id: ClientId.optional(),
    variantId: Id,
    quantity: Quantity.default(1),
    /** Chosen modifiers; each group's min/max selection rules are enforced. */
    modifierIds: z.array(Id).max(50).default([]),
    note: LineNote.optional(),
  })
  .meta({ id: 'AddCatalogLine' })

/** An open-price line that isn't in the catalog. */
export const AddCustomLine = z
  .strictObject({
    id: ClientId.optional(),
    name: Name,
    unitPriceMinor: NonNegativeMinorUnits,
    taxRateId: Id.nullable().default(null),
    quantity: Quantity.default(1),
    note: LineNote.optional(),
  })
  .meta({ id: 'AddCustomLine' })

export const AddLine = z.union([AddCatalogLine, AddCustomLine]).meta({ id: 'AddLine' })
export type AddLine = z.infer<typeof AddLine>

const Lines = z.array(AddLine).max(200)

export const CreateOrder = z
  .object({
    id: ClientId.optional(),
    storeId: Id,
    /** Online orders arrive through the shop API (`/v1/shop`), never here. */
    source: z.enum(['POS', 'ADMIN']).default('ADMIN'),
    customerId: Id.nullable().default(null),
    /** Who is selling: the staff profile clocked in at the register, if any. */
    staffProfileId: Id.nullable().default(null),
    isTab: z.boolean().default(false),
    tabName: TabName.nullable().default(null),
    /** The table it's at, in the same store. */
    tableId: Id.nullable().default(null),
    note: LineNote.nullable().default(null),
    lines: Lines.default([]),
  })
  .refine((o) => !o.isTab || o.tabName !== null, {
    path: ['tabName'],
    message: 'A tab needs a name',
  })
  .meta({ id: 'CreateOrder' })
export type CreateOrder = z.infer<typeof CreateOrder>

export const UpdateOrder = z
  .object({
    expectedVersion: ExpectedVersion,
    customerId: Id.nullable().optional(),
    isTab: z.boolean().optional(),
    tabName: TabName.nullable().optional(),
    /** Move the order to another table (or none). */
    tableId: Id.nullable().optional(),
    /** Who is serving it. */
    staffProfileId: Id.nullable().optional(),
    note: LineNote.nullable().optional(),
  })
  .meta({ id: 'UpdateOrder' })
export type UpdateOrder = z.infer<typeof UpdateOrder>

export const AddLines = z
  .object({ expectedVersion: ExpectedVersion, lines: Lines.min(1) })
  .meta({ id: 'AddLines' })
export type AddLines = z.infer<typeof AddLines>

export const VoidRequest = z
  .object({ expectedVersion: ExpectedVersion, reason: Reason })
  .meta({ id: 'VoidRequest' })
export type VoidRequest = z.infer<typeof VoidRequest>

export const CompleteOrder = z
  .object({
    expectedVersion: ExpectedVersion,
    /**
     * A business invoice: the buyer's tax details (`/tax-profiles`). Without it, a business that
     * issues tax documents issues a consumer invoice.
     */
    taxProfileId: Id.nullable().optional(),
  })
  .meta({ id: 'CompleteOrder' })
export type CompleteOrder = z.infer<typeof CompleteOrder>

/**
 * Take a payment on an open order. `amountMinor` is the amount applied to the order (for cash,
 * the register works out change) and can't exceed the balance due. Cash is built in; other
 * methods need a payment adapter configured for them, unless `external` says the payment was
 * already taken outside Tala (e.g. on a card terminal that isn't connected): it is then simply
 * recorded as successful, and refunds of it are recorded the same way.
 */
export const CreatePayment = z
  .object({
    id: ClientId.optional(),
    expectedVersion: ExpectedVersion,
    method: PaymentMethod,
    /** Which payment module, when several handle the method (see `/payment-modules`). */
    provider: z.string().min(1).max(64).optional(),
    amountMinor: MinorUnits.refine((n) => n > 0, 'Amount must be > 0'),
    tipMinor: NonNegativeMinorUnits.default(0),
    /** Charged outside Tala, e.g. on a standalone card terminal. Not for cash. */
    external: z.boolean().default(false),
    /** For external payments: the terminal's reference (approval code, last digits). */
    reference: z.string().trim().min(1).max(64).optional(),
    /**
     * One of the business's payment types (see `/payment-types`): recorded as an external payment
     * of the type's method. Implies `external`.
     */
    paymentTypeId: Id.optional(),
  })
  .refine((p) => !p.paymentTypeId || !p.provider, {
    path: ['paymentTypeId'],
    message: 'A payment type has no payment module',
  })
  .refine((p) => !p.external || p.method !== 'CASH', {
    path: ['external'],
    message: 'Cash is always recorded directly',
  })
  .refine((p) => !p.external || !p.provider, {
    path: ['provider'],
    message: 'An external payment has no payment module',
  })
  .refine((p) => p.external || p.paymentTypeId || !p.reference, {
    path: ['reference'],
    message: 'Only external payments take a reference',
  })
  .meta({ id: 'CreatePayment' })
export type CreatePayment = z.infer<typeof CreatePayment>

/**
 * Refund part or all of a successful payment, up to what's left of it. Optionally name the lines
 * being refunded and put their stock back.
 */
export const CreateRefund = z
  .object({
    id: ClientId.optional(),
    paymentId: Id,
    amountMinor: MinorUnits.refine((n) => n > 0, 'Amount must be > 0'),
    reason: Reason,
    lineIds: z.array(Id).max(200).default([]),
    /** Put back the stock the named lines took. Requires `lineIds`. */
    restock: z.boolean().default(false),
  })
  .refine((r) => !r.restock || r.lineIds.length > 0, {
    path: ['lineIds'],
    message: 'Name the lines to restock',
  })
  .meta({ id: 'CreateRefund' })
export type CreateRefund = z.infer<typeof CreateRefund>

/**
 * Take an amount or a percentage off a line or the whole order, with a reason. Staff can go up to
 * the business's limit (`staffDiscountLimitBps`); above it, a manager approves by entering their
 * PIN at the register (`approvalPin`), or a manager or owner applies it themselves. Without
 * approval the answer is 403 `approval_required`.
 */
export const AddDiscount = z
  .object({
    id: ClientId.optional(),
    expectedVersion: ExpectedVersion,
    /** A line on the order; omit for the whole order. */
    lineId: Id.optional(),
    kind: DiscountKind,
    value: z.number().int().min(1),
    reason: z.string().trim().min(1).max(100),
    /** A manager's register PIN, when the discount is over the staff limit. */
    approvalPin: z
      .string()
      .regex(/^\d{4,6}$/)
      .optional(),
  })
  .refine((d) => d.kind !== 'PERCENT' || d.value <= 10_000, {
    path: ['value'],
    message: 'At most 100%',
  })
  .meta({ id: 'AddDiscount' })
export type AddDiscount = z.infer<typeof AddDiscount>

export const RemoveDiscount = z
  .object({ expectedVersion: ExpectedVersion })
  .meta({ id: 'RemoveDiscount' })
export type RemoveDiscount = z.infer<typeof RemoveDiscount>

export const OrderDiscountParams = z.object({ tenantId: Id, id: Id, discountId: Id })

/** `number` sorts like `opened`: numbers are given in the order orders are opened. */
export const OrderSort = z.enum(['opened', 'closed', 'number', 'total'])
export type OrderSort = z.infer<typeof OrderSort>

/** Filters shared by the orders list, its summary and its export. */
export const OrderFilter = z.object({
  storeId: Id.optional(),
  status: OrderStatus.optional(),
  /** `any`: some money refunded; `full`: all of it; `partial`: some but not all; `none`. */
  refund: z.enum(['any', 'full', 'partial', 'none']).optional(),
  isTab: z.stringbool().optional(),
  /** Online orders in these states, comma-separated: `PAID,READY`. */
  fulfillment: z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(OrderFulfillment).min(1))
    .optional(),
  /** Placed on this online channel, or `none` for sales in the store. */
  channelId: z.union([Id, z.literal('none')]).optional(),
  customerId: Id.optional(),
  /** Who sold it. */
  staffProfileId: Id.optional(),
  /** Paid (at least in part) this way: a method, a payment type, or a payment module. */
  method: PaymentMethod.optional(),
  paymentTypeId: Id.optional(),
  provider: z.string().min(1).max(64).optional(),
  /** Its tax document's status or kind, when the business issues them. */
  fiscalStatus: FiscalDocumentStatus.optional(),
  fiscalKind: z.string().min(1).max(50).optional(),
  /** Order number, tab name, customer name or email, or tax document number. */
  q: z.string().trim().min(1).max(100).optional(),
  /**
   * Business days (`YYYY-MM-DD`), inclusive, in each store's time zone and day cut-off: a sale
   * counts on the day it was completed, an open or voided order on the day it was opened.
   */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  minTotal: z.coerce.number().int().min(0).optional(),
  maxTotal: z.coerce.number().int().min(0).optional(),
})
export type OrderFilter = z.infer<typeof OrderFilter>

export const OrderListQuery = OrderFilter.extend({
  /** Opaque, from the previous page. */
  cursor: Cursor.optional(),
  sort: OrderSort.default('opened'),
  dir: z.enum(['asc', 'desc']).default('desc'),
})
export type OrderListQuery = z.infer<typeof OrderListQuery>

/** An order in the list, with what the list shows about it. */
export const OrderListItem = z
  .object({
    ...orderFields,
    staffName: z.string().nullable(),
    customerName: z.string().nullable(),
    customerEmail: z.string().nullable(),
    /** The online channel it was placed on. */
    channelName: z.string().nullable(),
    /** How it was paid, e.g. ["Cash", "Card"]. */
    paymentLabels: z.array(z.string()),
    /** Its current tax document. */
    fiscal: z
      .object({ label: z.string(), number: z.string().nullable(), status: FiscalDocumentStatus })
      .nullable(),
  })
  .meta({ id: 'OrderListItem' })
export type OrderListItem = z.infer<typeof OrderListItem>

/** Totals for everything an order filter matches, per currency. */
export const OrderTotals = z
  .object({
    data: z.array(
      z.object({
        currency: z.string(),
        count: z.number().int(),
        subtotalMinor: z.number().int(),
        taxMinor: z.number().int(),
        totalMinor: z.number().int(),
        tipMinor: z.number().int(),
        refundedMinor: z.number().int(),
        /** Total less refunds. */
        netMinor: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'OrderTotals' })
export type OrderTotals = z.infer<typeof OrderTotals>

export const OrderLineParams = z.object({ tenantId: Id, id: Id, lineId: Id })
