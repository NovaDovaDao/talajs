import {
  type CreateFloorSection,
  type CreateFloorTable,
  type FloorTableKind,
  type FloorView,
  type GridSpot,
  type HandOffTabs,
  type ListQuery,
  type MergeTab,
  type MoveLines,
  type UpdateFloorSection,
  type UpdateFloorTable,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { emit } from '../events/publish.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext, TenantTx } from '../types.js'
import { assertStoreAccess, storeFilter } from './access.js'
import { archivedFilter } from './archive.js'
import { audit } from './audit.js'
import {
  assertStaff,
  assertTable,
  committedMinor,
  type LockedOrder,
  loadOrder,
  lockOrder,
  reprice,
} from './orders.js'
import { refreshPromotions, removePromotionDiscounts } from './promotions.js'

/**
 * Tables, sections and moving things between tabs (docs/design/tables.md). The floor is
 * configuration: sections hold tables, and a tab can sit at a table.
 */

const conflict = (message: string) => new HttpError(409, 'invalid_state', message)
const invalid = (message: string) => new HttpError(422, 'validation_error', message)

// ── sections ────────────────────────────────────────────────────────────────

const sectionSelect = {
  id: true,
  storeId: true,
  name: true,
  position: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FloorSectionSelect

type FloorQuery = ListQuery & { storeId?: string | undefined }

export async function listSections(ctx: TenantContext, query: FloorQuery) {
  if (query.storeId) assertStoreAccess(ctx, query.storeId)
  const rows = await ctx.db.floorSection.findMany({
    where: withCursor(
      {
        ...archivedFilter(query),
        ...storeFilter(ctx),
        ...(query.storeId ? { storeId: query.storeId } : {}),
      },
      query,
    ),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select: sectionSelect,
  })
  return toPage(rows, query.limit)
}

async function findSection(ctx: TenantContext, tx: Pick<TenantTx, 'floorSection'>, id: string) {
  const row = await tx.floorSection.findUnique({ where: { id }, select: sectionSelect })
  if (!row) throw notFound('Section')
  assertStoreAccess(ctx, row.storeId)
  return row
}

export const getSection = (ctx: TenantContext, id: string) => findSection(ctx, ctx.db, id)

const nameTaken = (e: unknown, what: string) => {
  if (e instanceof Error && 'code' in e && e.code === 'P2002') {
    return new HttpError(409, 'conflict', `There's already a ${what} with this name in the store`)
  }
  return e
}

export async function createSection(ctx: TenantContext, input: CreateFloorSection) {
  assertStoreAccess(ctx, input.storeId)
  const store = await ctx.db.store.findUnique({
    where: { id: input.storeId },
    select: { id: true },
  })
  if (!store) throw notFound('Store')
  return ctx.db.floorSection
    .create({
      data: { ...input, id: input.id ?? uuidv7(), tenantId: ctx.tenantId },
      select: sectionSelect,
    })
    .catch((e: unknown) => {
      throw nameTaken(e, 'section')
    })
}

export async function updateSection(ctx: TenantContext, id: string, input: UpdateFloorSection) {
  await findSection(ctx, ctx.db, id)
  return ctx.db.floorSection
    .update({ where: { id }, data: input, select: sectionSelect })
    .catch((e: unknown) => {
      throw nameTaken(e, 'section')
    })
}

export async function setSectionArchived(ctx: TenantContext, id: string, archived: boolean) {
  return ctx.db.$transaction(async (tx) => {
    await findSection(ctx, tx, id)
    if (archived) {
      const tables = await tx.floorTable.count({ where: { sectionId: id, archivedAt: null } })
      if (tables > 0) throw conflict('The section has tables; move or archive them first')
    }
    return tx.floorSection.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      select: sectionSelect,
    })
  })
}

// ── tables ──────────────────────────────────────────────────────────────────

const tableSelect = {
  id: true,
  storeId: true,
  sectionId: true,
  name: true,
  kind: true,
  seats: true,
  position: true,
  gridRow: true,
  gridCol: true,
  gridW: true,
  gridH: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FloorTableSelect
type TableRow = Prisma.FloorTableGetPayload<{ select: typeof tableSelect }>

interface Table extends Omit<TableRow, 'kind' | 'gridRow' | 'gridCol' | 'gridW' | 'gridH'> {
  kind: FloorTableKind
  grid: { row: number; col: number; w: number; h: number } | null
}

const toTable = ({ gridRow, gridCol, gridW, gridH, ...t }: TableRow): Table => ({
  ...t,
  grid:
    gridRow !== null && gridCol !== null
      ? { row: gridRow, col: gridCol, w: gridW, h: gridH }
      : null,
})

const gridData = (grid: GridSpot | null) =>
  grid
    ? { gridRow: grid.row, gridCol: grid.col, gridW: grid.w, gridH: grid.h }
    : { gridRow: null, gridCol: null, gridW: 1, gridH: 1 }

/** Two tables can't share a spot on a section's grid. */
async function assertSpotFree(tx: TenantTx, sectionId: string, grid: GridSpot, exceptId?: string) {
  const others = await tx.floorTable.findMany({
    where: {
      sectionId,
      archivedAt: null,
      gridRow: { not: null },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { name: true, gridRow: true, gridCol: true, gridW: true, gridH: true },
  })
  const hit = others.find(
    (o) =>
      o.gridRow !== null &&
      o.gridCol !== null &&
      o.gridRow < grid.row + grid.h &&
      grid.row < o.gridRow + o.gridH &&
      o.gridCol < grid.col + grid.w &&
      grid.col < o.gridCol + o.gridW,
  )
  if (hit) throw conflict(`That spot overlaps ${hit.name}; pick another`)
}

export async function listTables(ctx: TenantContext, query: FloorQuery) {
  if (query.storeId) assertStoreAccess(ctx, query.storeId)
  const rows = await ctx.db.floorTable.findMany({
    where: withCursor(
      {
        ...archivedFilter(query),
        ...storeFilter(ctx),
        ...(query.storeId ? { storeId: query.storeId } : {}),
      },
      query,
    ),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select: tableSelect,
  })
  const page = toPage(rows, query.limit)
  return { ...page, data: page.data.map(toTable) }
}

async function findTable(ctx: TenantContext, tx: Pick<TenantTx, 'floorTable'>, id: string) {
  const row = await tx.floorTable.findUnique({ where: { id }, select: tableSelect })
  if (!row) throw notFound('Table')
  assertStoreAccess(ctx, row.storeId)
  return row
}

export const getTable = async (ctx: TenantContext, id: string) =>
  toTable(await findTable(ctx, ctx.db, id))

export async function createTable(ctx: TenantContext, input: CreateFloorTable) {
  const { grid, ...fields } = input
  return ctx.db.$transaction(async (tx) => {
    const section = await findSection(ctx, tx, input.sectionId)
    if (section.archivedAt) throw conflict('The section is archived')
    if (grid) await assertSpotFree(tx, section.id, grid)
    const row = await tx.floorTable
      .create({
        data: {
          ...fields,
          ...gridData(grid),
          id: input.id ?? uuidv7(),
          tenantId: ctx.tenantId,
          storeId: section.storeId,
        },
        select: tableSelect,
      })
      .catch((e: unknown) => {
        throw nameTaken(e, 'table')
      })
    return toTable(row)
  })
}

export async function updateTable(ctx: TenantContext, id: string, input: UpdateFloorTable) {
  const { grid, ...fields } = input
  return ctx.db.$transaction(async (tx) => {
    const current = await findTable(ctx, tx, id)
    const sectionId = input.sectionId ?? current.sectionId
    if (input.sectionId && input.sectionId !== current.sectionId) {
      const section = await findSection(ctx, tx, input.sectionId)
      if (section.storeId !== current.storeId) throw invalid('Pick a section in the same store')
      if (section.archivedAt) throw conflict('The section is archived')
    }
    // Keep the spot when only the section changes; it has to be free there too.
    const spot =
      grid !== undefined
        ? grid
        : current.gridRow !== null && current.gridCol !== null
          ? { row: current.gridRow, col: current.gridCol, w: current.gridW, h: current.gridH }
          : null
    if (spot) await assertSpotFree(tx, sectionId, spot, id)
    const row = await tx.floorTable
      .update({
        where: { id },
        data: { ...fields, ...(grid === undefined ? {} : gridData(grid)) },
        select: tableSelect,
      })
      .catch((e: unknown) => {
        throw nameTaken(e, 'table')
      })
    return toTable(row)
  })
}

export async function setTableArchived(ctx: TenantContext, id: string, archived: boolean) {
  return ctx.db.$transaction(async (tx) => {
    const current = await findTable(ctx, tx, id)
    if (archived) {
      const open = await tx.order.count({ where: { tableId: id, status: 'OPEN' } })
      if (open > 0) throw conflict('The table has open tabs; move or close them first')
    } else {
      const section = await findSection(ctx, tx, current.sectionId)
      if (section.archivedAt) throw conflict('Restore its section first')
      if (current.gridRow !== null && current.gridCol !== null) {
        await assertSpotFree(
          tx,
          current.sectionId,
          { row: current.gridRow, col: current.gridCol, w: current.gridW, h: current.gridH },
          id,
        )
      }
    }
    const row = await tx.floorTable.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      select: tableSelect,
    })
    return toTable(row)
  })
}

// ── the floor ───────────────────────────────────────────────────────────────

/** Sections, tables and open tabs for the register's floor. */
export async function floorView(ctx: TenantContext, storeId: string): Promise<FloorView> {
  assertStoreAccess(ctx, storeId)
  const [sections, tables, tabs, staff, shifts] = await Promise.all([
    ctx.db.floorSection.findMany({
      where: { storeId, archivedAt: null },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: sectionSelect,
    }),
    ctx.db.floorTable.findMany({
      where: { storeId, archivedAt: null },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: tableSelect,
    }),
    ctx.db.order.findMany({
      // Online orders are fulfilled at the counter, not served at tables.
      where: {
        storeId,
        status: 'OPEN',
        fulfillment: null,
        OR: [{ isTab: true }, { tableId: { not: null } }],
      },
      orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        number: true,
        tabName: true,
        tableId: true,
        staffProfileId: true,
        staffProfile: { select: { displayName: true } },
        openedAt: true,
        totalMinor: true,
        currency: true,
        version: true,
        lines: {
          where: { voidedAt: null },
          orderBy: { addedAt: 'desc' },
          take: 1,
          select: { addedAt: true },
        },
        payments: {
          where: { status: 'SUCCESS' },
          select: {
            amountMinor: true,
            refunds: { where: { status: 'SUCCESS' }, select: { amountMinor: true } },
          },
        },
      },
    }),
    ctx.db.staffProfile.findMany({
      where: { archivedAt: null, storeIds: { has: storeId } },
      orderBy: { displayName: 'asc' },
      select: { id: true, displayName: true },
    }),
    ctx.db.shift.findMany({
      where: { storeId, endAt: null },
      select: { staffProfileId: true },
    }),
  ])
  const working = new Set(shifts.map((s) => s.staffProfileId))
  return {
    staff: staff
      .map((s) => ({ id: s.id, name: s.displayName, working: working.has(s.id) }))
      .sort((a, b) => Number(b.working) - Number(a.working)),
    sections: sections.map((s) => ({
      ...s,
      archivedAt: null,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    })),
    tables: tables.map((t) => {
      const table = toTable(t)
      return {
        ...table,
        archivedAt: null,
        createdAt: table.createdAt.toISOString(),
        updatedAt: table.updatedAt.toISOString(),
      }
    }),
    tabs: tabs.map(({ staffProfile, lines, payments, ...t }) => {
      const paid = payments.reduce(
        (sum, p) => sum + p.amountMinor - p.refunds.reduce((r, x) => r + x.amountMinor, 0),
        0,
      )
      return {
        ...t,
        staffName: staffProfile?.displayName ?? null,
        openedAt: t.openedAt.toISOString(),
        lastLineAt: lines[0]?.addedAt.toISOString() ?? null,
        balanceDueMinor: Math.max(t.totalMinor - paid, 0),
      }
    }),
  }
}

// ── moving things between tabs ──────────────────────────────────────────────

/** Lock both orders, lower id first, so two moves the other way round can't deadlock. */
async function lockPair(
  ctx: TenantContext,
  tx: TenantTx,
  fromId: string,
  toId: string,
  expectedVersion: number | undefined,
) {
  if (fromId === toId) throw invalid('Pick a different tab')
  const locked = new Map<string, LockedOrder>()
  for (const id of [fromId, toId].sort()) {
    locked.set(id, await lockOrder(ctx, tx, id, id === fromId ? expectedVersion : undefined))
  }
  const from = locked.get(fromId) as LockedOrder
  const to = locked.get(toId) as LockedOrder
  await assertMovable(tx, from, to)
  return { from, to }
}

async function assertMovable(tx: TenantTx, from: LockedOrder, to: LockedOrder) {
  if (from.storeId !== to.storeId) throw invalid('Both tabs have to be in the same store')
  if (from.currency !== to.currency || from.pricesIncludeTax !== to.pricesIncludeTax) {
    throw conflict("These tabs are priced differently, so lines can't move between them")
  }
  const online = await tx.order.count({
    where: { id: { in: [from.id, to.id] }, fulfillment: { not: null } },
  })
  if (online > 0) throw conflict("Online orders can't be moved or merged")
  const pending = await tx.payment.count({ where: { orderId: from.id, status: 'PENDING' } })
  if (pending > 0) throw conflict('A payment is in progress on this tab; finish or cancel it first')
}

/**
 * Put lines on another order: stock stays taken, manual line discounts go with them, and
 * automatic promotions are worked out again on both orders.
 */
async function transferLines(
  ctx: TenantContext,
  tx: TenantTx,
  from: LockedOrder,
  to: LockedOrder,
  lineIds: string[],
) {
  const discounts = await tx.orderDiscount.findMany({
    where: { orderId: from.id, lineId: { in: lineIds }, removedAt: null },
    select: {
      id: true,
      source: true,
      code: true,
      paymentId: true,
      addedLine: true,
      promotion: { select: { trigger: true } },
    },
  })
  for (const d of discounts) {
    if (d.addedLine) throw conflict("A free item from a promotion can't be moved")
    if (d.source === 'LOYALTY') {
      throw conflict('Points were spent on one of these items; take that reward off first')
    }
    if (d.paymentId || d.code || (d.promotion && d.promotion.trigger !== 'AUTOMATIC')) {
      throw conflict('One of these items has a code or payment discount; take it off first')
    }
  }
  const automatic = discounts.filter((d) => d.source === 'PROMOTION').map((d) => d.id)
  if (automatic.length > 0) {
    await removePromotionDiscounts(ctx, tx, from, { id: { in: automatic } }, 'Moved to another tab')
  }
  const manual = discounts.filter((d) => d.source === 'MANUAL').map((d) => d.id)
  await tx.orderLine.updateMany({ where: { id: { in: lineIds } }, data: { orderId: to.id } })
  if (manual.length > 0) {
    await tx.orderDiscount.updateMany({ where: { id: { in: manual } }, data: { orderId: to.id } })
  }
  for (const order of [from, to]) {
    await refreshPromotions(ctx, tx, order)
    await reprice(tx, order)
  }
}

/** Open a tab for lines moving off `from`: same store and server, its own number. */
async function openTabFor(
  ctx: TenantContext,
  tx: TenantTx,
  fromId: string,
  tab: { id?: string | undefined; tabName: string; tableId: string | null },
) {
  const from = await tx.order.findUniqueOrThrow({
    where: { id: fromId },
    select: { storeId: true, staffProfileId: true },
  })
  if (tab.tableId) await assertTable(tx, from.storeId, tab.tableId)
  const id = tab.id ?? uuidv7()
  if (await tx.order.findUnique({ where: { id }, select: { id: true } })) {
    throw new HttpError(409, 'conflict', 'An order with this id already exists')
  }
  const { nextOrderNumber, currency, pricesIncludeTax } = await tx.store.update({
    where: { id: from.storeId },
    data: { nextOrderNumber: { increment: 1 } },
    select: { nextOrderNumber: true, currency: true, pricesIncludeTax: true },
  })
  await tx.order.create({
    data: {
      id,
      tenantId: ctx.tenantId,
      storeId: from.storeId,
      staffProfileId: from.staffProfileId,
      number: String(nextOrderNumber - 1),
      source: ctx.terminal ? 'POS' : 'ADMIN',
      terminalId: ctx.terminal?.id ?? null,
      isTab: true,
      tabName: tab.tabName,
      tableId: tab.tableId,
      currency,
      pricesIncludeTax,
      openedBy: ctx.actor,
    },
  })
  return id
}

export async function moveLines(ctx: TenantContext, fromId: string, input: MoveLines) {
  const lineIds = [...new Set(input.lineIds)]
  return ctx.db.$transaction(async (tx) => {
    let toId: string
    let pair: { from: LockedOrder; to: LockedOrder }
    if ('orderId' in input.to) {
      toId = input.to.orderId
      pair = await lockPair(ctx, tx, fromId, toId, input.expectedVersion)
    } else {
      const from = await lockOrder(ctx, tx, fromId, input.expectedVersion)
      toId = await openTabFor(ctx, tx, fromId, input.to.newTab)
      const to = await lockOrder(ctx, tx, toId, undefined)
      await assertMovable(tx, from, to)
      pair = { from, to }
    }
    const lines = await tx.orderLine.findMany({
      where: { id: { in: lineIds }, orderId: fromId },
      select: { id: true, voidedAt: true },
    })
    if (lines.length !== lineIds.length) throw notFound('Order line')
    if (lines.some((l) => l.voidedAt)) throw conflict("Voided items can't be moved")

    await transferLines(ctx, tx, pair.from, pair.to, lineIds)
    const from = await loadOrder(ctx, tx, fromId)
    if (from.paidMinor > from.totalMinor) {
      throw conflict('Moving these items would leave this tab overpaid; refund a payment first')
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'order.lines_moved',
      subjectType: 'order',
      subjectId: fromId,
      details: { toOrderId: toId, lineIds },
    })
    return { from, to: await loadOrder(ctx, tx, toId) }
  })
}

/** Move every line onto another tab and void this one as merged. */
export async function mergeTab(ctx: TenantContext, fromId: string, input: MergeTab) {
  return ctx.db.$transaction(async (tx) => {
    const { from, to } = await lockPair(ctx, tx, fromId, input.intoOrderId, input.expectedVersion)
    if ((await committedMinor(tx, fromId)) > 0) {
      throw conflict("This tab has payments, so it can't be merged; move its items instead")
    }
    const wholeTab = await tx.orderDiscount.findMany({
      where: { orderId: fromId, lineId: null, removedAt: null },
      select: { id: true, source: true, code: true, promotion: { select: { trigger: true } } },
    })
    if (
      wholeTab.some(
        (d) => d.source !== 'PROMOTION' || d.code || d.promotion?.trigger !== 'AUTOMATIC',
      )
    ) {
      throw conflict('This tab has a discount on the whole tab; take it off before merging')
    }
    if (wholeTab.length > 0) {
      await removePromotionDiscounts(
        ctx,
        tx,
        from,
        { id: { in: wholeTab.map((d) => d.id) } },
        'Merged into another tab',
      )
    }
    // Free items a promotion added stay behind; the merged tab's promotions are worked out again.
    const added = await tx.orderDiscount.findMany({
      where: { orderId: fromId, addedLine: true, removedAt: null },
      select: { id: true },
    })
    if (added.length > 0) {
      await removePromotionDiscounts(
        ctx,
        tx,
        from,
        { id: { in: added.map((d) => d.id) } },
        'Merged into another tab',
      )
    }
    const lines = await tx.orderLine.findMany({
      where: { orderId: fromId, voidedAt: null },
      select: { id: true },
    })
    if (lines.length > 0) {
      await transferLines(
        ctx,
        tx,
        from,
        to,
        lines.map((l) => l.id),
      )
    }
    const into = await tx.order.findUniqueOrThrow({
      where: { id: to.id },
      select: { number: true, tabName: true },
    })
    await tx.order.update({
      where: { id: fromId },
      data: {
        status: 'VOIDED',
        mergedIntoId: to.id,
        voidedAt: new Date(),
        voidedBy: ctx.actor,
        voidReason: `Merged into ${into.tabName ?? `#${into.number}`}`,
      },
    })
    await emit(ctx, tx, 'order.voided', fromId, { mergedIntoId: to.id })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'order.merged',
      subjectType: 'order',
      subjectId: fromId,
      details: { intoOrderId: to.id },
    })
    return loadOrder(ctx, tx, to.id)
  })
}

/** Give open tabs to another server, or to no one. */
export async function handOff(ctx: TenantContext, input: HandOffTabs) {
  const ids = [...new Set(input.orderIds)].sort()
  return ctx.db.$transaction(async (tx) => {
    if (input.staffProfileId) await assertStaff(tx, input.staffProfileId)
    for (const id of ids) await lockOrder(ctx, tx, id, undefined)
    await tx.order.updateMany({
      where: { id: { in: ids } },
      data: { staffProfileId: input.staffProfileId },
    })
    for (const id of ids) {
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'order.handed_off',
        subjectType: 'order',
        subjectId: id,
        details: { staffProfileId: input.staffProfileId },
      })
    }
    return { orderIds: ids }
  })
}
