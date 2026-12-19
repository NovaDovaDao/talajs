import { z } from 'zod'
import { Id } from '../ids.js'
import { OrderSource } from './orders.js'

/**
 * The kitchen and bar screen: recent order lines, grouped into tickets by order, that staff mark
 * made. A screen can show only some categories (the bar's drinks, the kitchen's food); that choice
 * lives on the screen, not here.
 */

export const KitchenQuery = z.object({
  storeId: Id,
  /** How far back to look for lines, in hours. */
  sinceHours: z.coerce.number().int().min(1).max(48).default(12),
})
export type KitchenQuery = z.infer<typeof KitchenQuery>

export const KitchenLine = z.object({
  id: Id,
  itemName: z.string(),
  variantName: z.string().nullable(),
  quantity: z.number().int(),
  /** Modifier names, e.g. "Oat milk". */
  modifiers: z.array(z.string()),
  note: z.string().nullable(),
  /** The item's categories now, for screens that show only some categories. */
  categoryIds: z.array(Id),
  addedAt: z.iso.datetime(),
  preparedAt: z.iso.datetime().nullable(),
})
export type KitchenLine = z.infer<typeof KitchenLine>

export const KitchenTicket = z
  .object({
    orderId: Id,
    number: z.string(),
    source: OrderSource,
    tabName: z.string().nullable(),
    /** The table it's at, if any. */
    tableName: z.string().nullable().optional(),
    /** OPEN (a tab or a cart still being paid) or COMPLETED. */
    status: z.enum(['OPEN', 'COMPLETED']),
    openedAt: z.iso.datetime(),
    /** Online orders: when it's picked up (null: as soon as possible). Absent for other orders. */
    pickupAt: z.iso.datetime().nullable().optional(),
    /** Lines still to make first, oldest first; then the ones already made. */
    lines: z.array(KitchenLine),
  })
  .meta({ id: 'KitchenTicket' })
export type KitchenTicket = z.infer<typeof KitchenTicket>

export const KitchenTickets = z
  .object({
    /** The kitchen screen is on at this store (Store `kitchenScreen`); when off, no tickets. */
    enabled: z.boolean(),
    /** Orders with something still to make, the longest waiting first. */
    tickets: z.array(KitchenTicket),
    /** Orders finished in the last 30 minutes, the latest first (to undo a mistaken tap). */
    done: z.array(KitchenTicket),
  })
  .meta({ id: 'KitchenTickets' })
export type KitchenTickets = z.infer<typeof KitchenTickets>

export const MarkPrepared = z
  .object({
    orderId: Id,
    /** Which lines. Leave out for every line on the order. */
    lineIds: z.array(Id).min(1).max(200).optional(),
    /** False puts them back on the screen. */
    prepared: z.boolean().default(true),
  })
  .meta({ id: 'MarkPrepared' })
export type MarkPrepared = z.infer<typeof MarkPrepared>
