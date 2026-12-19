import { z } from 'zod'
import { ClientId, Id } from '../ids.js'
import { Timestamp } from './common.js'
import { ExpectedVersion, Order } from './orders.js'

/**
 * Tables and sections (docs/design/tables.md).
 *
 * - A store's floor is sections (the patio, the bar) holding tables, booths and bar seats.
 * - It's configuration, not a drawing: tables show as tiles in order, or on a small grid when a
 *   manager gives them a spot.
 * - A table can have several open tabs (separate checks); a tab sits at one table or none.
 */

const archived = { archivedAt: Timestamp.nullable() }
const timestamps = { createdAt: Timestamp, updatedAt: Timestamp }
const Position = z.number().int().min(0).max(1_000_000)

export const FloorListQuery = z.object({ storeId: Id.optional() })

export const FloorTableKind = z.enum(['TABLE', 'BOOTH', 'SEAT'])
export type FloorTableKind = z.infer<typeof FloorTableKind>

export const FloorSection = z
  .object({
    id: Id,
    storeId: Id,
    name: z.string(),
    position: z.number().int(),
    ...archived,
    ...timestamps,
  })
  .meta({ id: 'FloorSection' })
export type FloorSection = z.infer<typeof FloorSection>

const SectionName = z.string().trim().min(1).max(60)

export const CreateFloorSection = z
  .object({
    id: Id.optional(),
    storeId: Id,
    name: SectionName,
    position: Position.default(0),
  })
  .meta({ id: 'CreateFloorSection' })
export type CreateFloorSection = z.infer<typeof CreateFloorSection>

export const UpdateFloorSection = z
  .object({ name: SectionName.optional(), position: Position.optional() })
  .meta({ id: 'UpdateFloorSection' })
export type UpdateFloorSection = z.infer<typeof UpdateFloorSection>

const GridLine = z.number().int().min(1).max(24)
const GridSpan = z.number().int().min(1).max(6)

/** A spot on the section's grid. Rows and columns start at 1. */
export const GridSpot = z
  .object({
    row: GridLine,
    col: GridLine,
    w: GridSpan.default(1),
    h: GridSpan.default(1),
  })
  .meta({ id: 'GridSpot' })
export type GridSpot = z.infer<typeof GridSpot>

export const FloorTable = z
  .object({
    id: Id,
    storeId: Id,
    sectionId: Id,
    name: z.string(),
    kind: FloorTableKind,
    seats: z.number().int(),
    position: z.number().int(),
    /** Null: shown as a tile in `position` order. */
    grid: z
      .object({
        row: z.number().int(),
        col: z.number().int(),
        w: z.number().int(),
        h: z.number().int(),
      })
      .nullable(),
    ...archived,
    ...timestamps,
  })
  .meta({ id: 'FloorTable' })
export type FloorTable = z.infer<typeof FloorTable>

const TableName = z.string().trim().min(1).max(40)
const Seats = z.number().int().min(1).max(50)

export const CreateFloorTable = z
  .object({
    id: Id.optional(),
    sectionId: Id,
    name: TableName,
    kind: FloorTableKind.default('TABLE'),
    seats: Seats.default(2),
    position: Position.default(0),
    grid: GridSpot.nullable().default(null),
  })
  .meta({ id: 'CreateFloorTable' })
export type CreateFloorTable = z.infer<typeof CreateFloorTable>

export const UpdateFloorTable = z
  .object({
    sectionId: Id.optional(),
    name: TableName.optional(),
    kind: FloorTableKind.optional(),
    seats: Seats.optional(),
    position: Position.optional(),
    grid: GridSpot.nullable().optional(),
  })
  .meta({ id: 'UpdateFloorTable' })
export type UpdateFloorTable = z.infer<typeof UpdateFloorTable>

/** An open tab, as the floor shows it. */
export const FloorTab = z
  .object({
    id: Id,
    number: z.string(),
    tabName: z.string().nullable(),
    tableId: Id.nullable(),
    staffProfileId: Id.nullable(),
    staffName: z.string().nullable(),
    openedAt: Timestamp,
    /** When a line was last added: how long since the last round. */
    lastLineAt: Timestamp.nullable(),
    totalMinor: z.number().int(),
    balanceDueMinor: z.number().int(),
    currency: z.string(),
    version: z.number().int(),
  })
  .meta({ id: 'FloorTab' })
export type FloorTab = z.infer<typeof FloorTab>

/** `GET /stores/{id}/floor`: the store's sections and tables, and every open tab. */
export const FloorView = z
  .object({
    sections: z.array(FloorSection),
    tables: z.array(FloorTable),
    /** Open tabs, oldest first. Tabs with no table are bar tabs. */
    tabs: z.array(FloorTab),
    /** Who tabs can be handed to: the store's staff, those clocked in first. Names only. */
    staff: z.array(z.object({ id: Id, name: z.string(), working: z.boolean() })),
  })
  .meta({ id: 'FloorView' })
export type FloorView = z.infer<typeof FloorView>

/** Give tabs to another server (the end of a shift, or a section changing hands). */
export const HandOffTabs = z
  .object({
    orderIds: z.array(Id).min(1).max(200),
    /** Null: no one is serving them. */
    staffProfileId: Id.nullable(),
  })
  .meta({ id: 'HandOffTabs' })
export type HandOffTabs = z.infer<typeof HandOffTabs>

export const HandOffResult = z.object({ orderIds: z.array(Id) }).meta({ id: 'HandOffResult' })
export type HandOffResult = z.infer<typeof HandOffResult>

/**
 * Move lines to another open tab, or to a new tab (one guest moving to their own check, or a
 * round sent to the wrong table). Line discounts move with their lines.
 */
export const MoveLines = z
  .object({
    expectedVersion: ExpectedVersion,
    lineIds: z.array(Id).min(1).max(200),
    to: z.union([
      z.strictObject({ orderId: Id }),
      z.strictObject({
        newTab: z.object({
          id: ClientId.optional(),
          tabName: z.string().trim().min(1).max(100),
          tableId: Id.nullable().default(null),
        }),
      }),
    ]),
  })
  .meta({ id: 'MoveLines' })
export type MoveLines = z.infer<typeof MoveLines>

/** Put this tab's lines on another open tab and close this one. */
export const MergeTab = z
  .object({ expectedVersion: ExpectedVersion, intoOrderId: Id })
  .meta({ id: 'MergeTab' })
export type MergeTab = z.infer<typeof MergeTab>

/** Both tabs after a move. */
export const MoveLinesResult = z.object({ from: Order, to: Order }).meta({ id: 'MoveLinesResult' })
export type MoveLinesResult = z.infer<typeof MoveLinesResult>
