import { createRoute } from '@hono/zod-openapi'
import {
  CloseDay,
  CloseOut,
  CloseOutQuery,
  ModifierUsage,
  ModifierUsageQuery,
  Overview,
  OverviewQuery,
  SalesReport,
  SalesReportQuery,
  TenantParams,
} from '@talajs/contracts'
import { closeDay, closeOut } from '../domain/close-out.js'
import { overview } from '../domain/overview.js'
import { modifierUsage, salesReport } from '../domain/reports.js'
import {
  errorResponses,
  json,
  jsonBody,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'
import { requireRole } from '../middleware/index.js'

export function registerReportRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/reports/sales'),
      tags: ['Reports'],
      summary: 'Sales for a period',
      description:
        "Completed orders in one store between two dates (inclusive, in the store's time zone), totalled and grouped by day, item or payment method.",
      request: { params: TenantParams, query: SalesReportQuery },
      responses: { 200: json(SalesReport, 'The report'), ...errorResponses },
    }),
    async (c) => send(c, SalesReport, await salesReport(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/reports/modifier-usage'),
      tags: ['Reports'],
      summary: 'How often each modifier option is chosen',
      description:
        'Per item sold in the period: units sold, and how many were sold with each option. With `modifierGroupId`, only that group, plus its options never chosen.',
      request: { params: TenantParams, query: ModifierUsageQuery },
      responses: { 200: json(ModifierUsage, 'The report'), ...errorResponses },
    }),
    async (c) => send(c, ModifierUsage, await modifierUsage(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/reports/close-out'),
      tags: ['Reports'],
      summary: 'Close out a business day',
      description:
        "One store's business day (between its day cut-offs): sales, payments by type, the cash the drawer should hold, discounts and voids by person, tabs still open, and the cash counted if the day has been closed.",
      request: { params: TenantParams, query: CloseOutQuery },
      responses: { 200: json(CloseOut, 'The close-out'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, CloseOut, await closeOut(tenantOf(c), c.req.valid('query')))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/reports/close-out'),
      tags: ['Reports'],
      summary: 'Close a business day with the cash counted',
      description:
        'Records the cash counted against what was expected (in the activity log). Closing the same day again records a new count, which replaces the old one.',
      request: { params: TenantParams, ...jsonBody(CloseDay) },
      responses: { 200: json(CloseOut, 'The close-out'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, CloseOut, await closeDay(tenantOf(c), c.req.valid('json')))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/reports/overview'),
      tags: ['Reports'],
      summary: 'A store at a glance',
      description:
        "For managers' dashboards: today against the same weekday last week, today by hour against a typical day, the last 14 days, when the store is busy, what sells, and how people pay.",
      request: { params: TenantParams, query: OverviewQuery },
      responses: { 200: json(Overview, 'The overview'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, Overview, await overview(tenantOf(c), c.req.valid('query')))
    },
  )
}
