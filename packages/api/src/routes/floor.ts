import { createRoute } from '@hono/zod-openapi'
import {
  CreateFloorSection,
  CreateFloorTable,
  FloorListQuery,
  FloorSection,
  FloorTable,
  FloorView,
  HandOffResult,
  HandOffTabs,
  MergeTab,
  MoveLines,
  MoveLinesResult,
  Order,
  TenantParams,
  TenantResourceParams,
  UpdateFloorSection,
  UpdateFloorTable,
} from '@talajs/contracts'
import * as floor from '../domain/floor.js'
import {
  errorResponses,
  json,
  jsonBody,
  registerCrud,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'
import { requireRole } from '../middleware/index.js'

/** Tables and sections, and moving things between tabs (docs/design/tables.md). */
export function registerFloorRoutes<E>(app: TalaApp<E>) {
  registerCrud(app, {
    tag: 'Floor',
    path: '/floor-sections',
    noun: 'section',
    item: FloorSection,
    create: CreateFloorSection,
    update: UpdateFloorSection,
    listQuery: FloorListQuery,
    writeRole: 'MANAGER',
    handlers: {
      list: floor.listSections,
      get: floor.getSection,
      create: floor.createSection,
      update: floor.updateSection,
      archive: floor.setSectionArchived,
    },
  })

  registerCrud(app, {
    tag: 'Floor',
    path: '/floor-tables',
    noun: 'table',
    item: FloorTable,
    create: CreateFloorTable,
    update: UpdateFloorTable,
    listQuery: FloorListQuery,
    writeRole: 'MANAGER',
    handlers: {
      list: floor.listTables,
      get: floor.getTable,
      create: floor.createTable,
      update: floor.updateTable,
      archive: floor.setTableArchived,
    },
  })

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/stores/{id}/floor'),
      tags: ['Floor'],
      summary: "A store's floor: sections, tables and open tabs",
      description:
        'What the register shows: sections and tables in order, and every open tab (oldest first) with its table, server and balance. Tabs with no table are bar tabs.',
      request: { params: TenantResourceParams },
      responses: { 200: json(FloorView, 'The floor'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(c, FloorView, await floor.floorView(tenantOf(c), c.req.valid('param').id))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/hand-off'),
      tags: ['Orders'],
      summary: 'Give open tabs to another server',
      request: { params: TenantParams, ...jsonBody(HandOffTabs) },
      responses: { 200: json(HandOffResult, 'The tabs handed off'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(c, HandOffResult, await floor.handOff(tenantOf(c), c.req.valid('json')))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/move-lines'),
      tags: ['Orders'],
      summary: 'Move lines to another tab or a new one',
      description:
        "Stock stays taken and manual line discounts go with the lines; automatic promotions are worked out again on both tabs. Refused while a payment is in progress, for a promotion's free items, and if this tab would be left overpaid.",
      request: { params: TenantResourceParams, ...jsonBody(MoveLines) },
      responses: { 200: json(MoveLinesResult, 'Both tabs'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(
        c,
        MoveLinesResult,
        await floor.moveLines(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/merge'),
      tags: ['Orders'],
      summary: 'Merge this tab into another',
      description:
        'Every line goes to the other tab, and this one is voided with `mergedIntoId`. Refused if this tab has payments or a discount on the whole tab.',
      request: { params: TenantResourceParams, ...jsonBody(MergeTab) },
      responses: { 200: json(Order, 'The tab it was merged into'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(
        c,
        Order,
        await floor.mergeTab(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )
}
