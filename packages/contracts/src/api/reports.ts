import { z } from 'zod'
import { Id } from '../ids.js'

/** A calendar date in the store's time zone. */
const LocalDate = z.iso.date()

export const ReportQuery = z.object({
  storeId: Id,
  /** First day, inclusive, in the store's time zone. */
  from: LocalDate,
  /** Last day, inclusive. At most 366 days after `from`. */
  to: LocalDate,
})
export type ReportQuery = z.infer<typeof ReportQuery>

export const SalesGroupBy = z.enum(['day', 'item', 'payment_method'])

export const SalesReportQuery = ReportQuery.extend({ groupBy: SalesGroupBy.default('day') })
export type SalesReportQuery = z.infer<typeof SalesReportQuery>

const Totals = z.object({
  orders: z.number().int(),
  subtotalMinor: z.number().int(),
  discountMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  tipMinor: z.number().int(),
  /** Successful refunds made in the period, on any order. */
  refundedMinor: z.number().int(),
})

export const SalesReport = z
  .object({
    storeId: Id,
    currency: z.string(),
    timezone: z.string(),
    from: z.string(),
    to: z.string(),
    groupBy: SalesGroupBy,
    /** Completed orders, by completion time. Voided orders and lines are excluded. */
    totals: Totals,
    /** Shape depends on `groupBy`; every row has `key` and `label`. */
    rows: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        orders: z.number().int().optional(),
        quantity: z.number().int().optional(),
        count: z.number().int().optional(),
        amountMinor: z.number().int(),
        tipMinor: z.number().int().optional(),
      }),
    ),
  })
  .meta({ id: 'SalesReport' })
export type SalesReport = z.infer<typeof SalesReport>

export const ModifierUsageQuery = ReportQuery.extend({ modifierGroupId: Id.optional() })
export type ModifierUsageQuery = z.infer<typeof ModifierUsageQuery>

export const ModifierUsage = z
  .object({
    storeId: Id,
    from: z.string(),
    to: z.string(),
    /** Per item sold in the period: units sold and how often each option was chosen with it. */
    items: z.array(
      z.object({
        itemName: z.string(),
        unitsSold: z.number().int(),
        options: z.array(
          z.object({
            modifierId: Id.nullable(),
            groupName: z.string(),
            name: z.string(),
            /** Units sold with this option. */
            count: z.number().int(),
            /** `count / unitsSold`, 0 to 1. */
            share: z.number(),
          }),
        ),
      }),
    ),
    /** With `modifierGroupId`: the group's current options that were never chosen. */
    unusedOptions: z.array(z.object({ modifierId: Id, name: z.string() })),
  })
  .meta({ id: 'ModifierUsage' })
export type ModifierUsage = z.infer<typeof ModifierUsage>
