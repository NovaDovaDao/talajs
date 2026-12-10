import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { NonNegativeMinorUnits } from '../money.js'
import { Name, Timestamp } from './common.js'

/**
 * Price changes: new prices for many variants at once, now or at a set time (a new menu on the
 * first of the month). A scheduled change is applied by the Cron Trigger (`sweepPriceChanges`),
 * so it takes effect within a few minutes of its time, and registers pick it up as they sync.
 */

export const PriceChangeStatus = z.enum(['SCHEDULED', 'APPLIED', 'CANCELED'])
export type PriceChangeStatus = z.infer<typeof PriceChangeStatus>

export const PriceChange = z
  .object({
    id: Id,
    name: z.string(),
    /** When it applies (or applied). */
    effectiveAt: Timestamp,
    status: PriceChangeStatus,
    changes: z.array(
      z.object({
        variantId: Id,
        priceMinor: z.number().int(),
        /** The price before, once applied; null if the variant was gone by then. */
        fromMinor: z.number().int().nullable(),
      }),
    ),
    appliedAt: Timestamp.nullable(),
    createdBy: z.string(),
    createdAt: Timestamp,
  })
  .meta({ id: 'PriceChange' })
export type PriceChange = z.infer<typeof PriceChange>

export const CreatePriceChange = z
  .object({
    id: ClientId.optional(),
    name: Name.max(100).default('Price change'),
    /** Omit (or a time already past) to apply now. */
    effectiveAt: z.iso.datetime({ offset: true }).nullable().default(null),
    changes: z
      .array(z.strictObject({ variantId: Id, priceMinor: NonNegativeMinorUnits }))
      .min(1)
      .max(1000)
      .refine((c) => new Set(c.map((x) => x.variantId)).size === c.length, {
        message: 'Each variant once',
      }),
  })
  .meta({ id: 'CreatePriceChange' })
export type CreatePriceChange = z.infer<typeof CreatePriceChange>

export const PriceChangeListQuery = z.object({ status: PriceChangeStatus.optional() })
