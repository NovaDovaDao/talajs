import { createRoute } from '@hono/zod-openapi'
import {
  ModifierUsage,
  ModifierUsageQuery,
  SalesReport,
  SalesReportQuery,
  TenantParams,
} from '@talajs/contracts'
import { modifierUsage, salesReport } from '../domain/reports.js'
import { errorResponses, json, send, type TalaApp, tenantOf, tenantPath } from '../lib/openapi.js'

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
}
