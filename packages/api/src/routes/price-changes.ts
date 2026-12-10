import { createRoute } from '@hono/zod-openapi'
import {
  CreatePriceChange,
  ListQuery,
  Page,
  PriceChange,
  PriceChangeListQuery,
  TenantParams,
  TenantResourceParams,
} from '@talajs/contracts'
import * as priceChanges from '../domain/price-changes.js'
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

export function registerPriceChangeRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/price-changes'),
      tags: ['Price changes'],
      summary: 'List price changes, newest first',
      request: { params: TenantParams, query: ListQuery.extend(PriceChangeListQuery.shape) },
      responses: { 200: json(Page(PriceChange), 'A page of price changes'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        Page(PriceChange),
        await priceChanges.listPriceChanges(tenantOf(c), c.req.valid('query')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/price-changes'),
      tags: ['Price changes'],
      summary: 'Change many prices, now or at a set time',
      description:
        'Without `effectiveAt` (or with a time already past) it applies now. Otherwise it applies within a few minutes of that time, when the Cron Trigger runs `sweepPriceChanges`. Repeating the request with the same `id` returns it unchanged with 200.',
      request: { params: TenantParams, ...jsonBody(CreatePriceChange) },
      responses: {
        201: json(PriceChange, 'The price change'),
        200: json(PriceChange, 'A price change with this id already existed'),
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const { change, created } = await priceChanges.createPriceChange(
        tenantOf(c),
        c.req.valid('json'),
      )
      return send(c, PriceChange, change, created ? 201 : 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: tenantPath('/price-changes/{id}'),
      tags: ['Price changes'],
      summary: 'Cancel a scheduled price change',
      description: 'Only before it applies. To undo an applied one, make a new price change.',
      request: { params: TenantResourceParams },
      responses: { 200: json(PriceChange, 'The canceled price change'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        PriceChange,
        await priceChanges.cancelPriceChange(tenantOf(c), c.req.valid('param').id),
      )
    },
  )
}
