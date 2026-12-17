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

/**
 * `discount`: one row per promotion (`promotion:<id>`) and per manual discount reason
 * (`manual:<reason>`) and for points spent (`loyalty`), with the orders it was on and what it took off.
 * `channel`: one row per online channel (`channel:<id>`) and one for sales in the store (`store`).
 */
export const SalesGroupBy = z.enum(['day', 'item', 'payment_method', 'discount', 'channel'])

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

// ── closing the day ─────────────────────────────────────────────────────────

export const CloseOutQuery = z.object({
  storeId: Id,
  /** The business day (the store's day cut-off applies), `YYYY-MM-DD`. */
  date: LocalDate,
})
export type CloseOutQuery = z.infer<typeof CloseOutQuery>

const ByActor = z.array(
  z.object({
    /** `user:…`, `staff:<id>`, `terminal:<id>`, … (the admin shows names). */
    actor: z.string(),
    count: z.number().int(),
    amountMinor: z.number().int(),
  }),
)

/**
 * Everything for closing a business day at a store: what was sold and how it was paid, the cash
 * that should be in the drawer, discounts and voids (by reason and by person), refunds, and tabs
 * still open. Closing records the cash counted against what was expected.
 */
export const CloseOut = z
  .object({
    storeId: Id,
    date: z.string(),
    currency: z.string(),
    /** The day's start and end (instants). */
    startsAt: z.string(),
    endsAt: z.string(),
    /** The day is over (its end has passed). */
    over: z.boolean(),
    sales: z.object({
      orders: z.number().int(),
      /** Before discounts. */
      grossMinor: z.number().int(),
      discountMinor: z.number().int(),
      taxMinor: z.number().int(),
      totalMinor: z.number().int(),
      tipMinor: z.number().int(),
      /** Refunds made during the day, on any order from this store. */
      refundedMinor: z.number().int(),
    }),
    payments: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        count: z.number().int(),
        amountMinor: z.number().int(),
        tipMinor: z.number().int(),
      }),
    ),
    cash: z.object({
      /** Cash taken for completed orders, tips included. */
      takenMinor: z.number().int(),
      /** Cash handed back as refunds. */
      refundedMinor: z.number().int(),
      /** What the day added to the drawer (not counting the float it started with). */
      expectedMinor: z.number().int(),
    }),
    discounts: z.array(
      z.object({
        label: z.string(),
        source: z.enum(['PROMOTION', 'MANUAL', 'LOYALTY']),
        count: z.number().int(),
        amountMinor: z.number().int(),
      }),
    ),
    /** Manual discounts by who gave them. */
    discountsByStaff: ByActor,
    voids: z.object({
      orders: z.number().int(),
      ordersMinor: z.number().int(),
      lines: z.number().int(),
      linesMinor: z.number().int(),
      byStaff: ByActor,
    }),
    openTabs: z.object({ count: z.number().int(), balanceMinor: z.number().int() }),
    /** Set once someone has closed the day. */
    closed: z
      .object({
        at: z.string(),
        by: z.string(),
        countedCashMinor: z.number().int(),
        /** Counted minus expected: negative is short. */
        differenceMinor: z.number().int(),
        note: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'CloseOut' })
export type CloseOut = z.infer<typeof CloseOut>

export const CloseDay = z
  .object({
    storeId: Id,
    date: LocalDate,
    /** The cash the day added to the drawer, as counted (the float taken out). */
    countedCashMinor: z.number().int(),
    note: z.string().trim().max(500).optional(),
  })
  .meta({ id: 'CloseDay' })
export type CloseDay = z.infer<typeof CloseDay>

// ── overview ────────────────────────────────────────────────────────────────

export const OverviewQuery = z.object({ storeId: Id })
export type OverviewQuery = z.infer<typeof OverviewQuery>

const Kpis = z.object({
  /** Completed orders' totals (tax included, tips not). */
  salesMinor: z.number().int(),
  orders: z.number().int(),
  tipMinor: z.number().int(),
})

/**
 * A store at a glance, for managers: today against the same weekday last week (up to the same
 * time), today by hour against a typical day, the last 14 days, when it's busy, what sells, and
 * how people pay. Days are business days (the store's cut-off), hours are local.
 */
export const Overview = z
  .object({
    storeId: Id,
    currency: z.string(),
    timezone: z.string(),
    /** Today's business day. */
    date: z.string(),
    today: Kpis,
    /** The same weekday a week ago, up to the same time of day. */
    lastWeek: Kpis,
    /**
     * Each local hour of the business day, starting at the cut-off hour. `typicalMinor` is the
     * average of the last four same weekdays that had sales; null when there are none yet.
     */
    hours: z.array(
      z.object({
        hour: z.number().int().min(0).max(23),
        salesMinor: z.number().int(),
        typicalMinor: z.number().int().nullable(),
      }),
    ),
    /** The last 14 business days, oldest first, today last. */
    days: z.array(
      z.object({ date: z.string(), salesMinor: z.number().int(), orders: z.number().int() }),
    ),
    /**
     * Average orders per weekday (0 = Sunday) and local hour over the last four weeks, today not
     * included. Only cells with orders are listed.
     */
    busy: z.array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        hour: z.number().int().min(0).max(23),
        orders: z.number(),
      }),
    ),
    /** Best sellers over the last 7 business days, by amount, at most 8. */
    topItems: z.array(
      z.object({ name: z.string(), quantity: z.number().int(), amountMinor: z.number().int() }),
    ),
    /** Today's payments by way of paying (as in the close-out), tips included. */
    payments: z.array(
      z.object({ key: z.string(), label: z.string(), amountMinor: z.number().int() }),
    ),
  })
  .meta({ id: 'Overview' })
export type Overview = z.infer<typeof Overview>
