import { createRoute } from '@hono/zod-openapi'
import {
  Cursor,
  CustomerLoyalty,
  ListQuery,
  LoyaltyAdjustment,
  LoyaltyProgram,
  Order,
  RedeemPoints,
  TenantParams,
  TenantResourceParams,
  UpdateLoyaltyProgram,
} from '@talajs/contracts'
import * as loyalty from '../domain/loyalty.js'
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

const tags = ['Loyalty']

/** Loyalty points (docs/design/loyalty.md). */
export function registerLoyaltyRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/loyalty'),
      tags,
      summary: 'The loyalty program',
      description: 'Off, with the default rules, until an owner saves it.',
      request: { params: TenantParams },
      responses: { 200: json(LoyaltyProgram, 'The program'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(c, LoyaltyProgram, await loyalty.getProgram(tenantOf(c)))
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: tenantPath('/loyalty'),
      tags,
      summary: 'Change the loyalty program',
      description:
        'Owners. Fields left out keep their value. New rules apply to orders completed from now on.',
      request: { params: TenantParams, ...jsonBody(UpdateLoyaltyProgram) },
      responses: { 200: json(LoyaltyProgram, 'The program'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      return send(c, LoyaltyProgram, await loyalty.updateProgram(tenantOf(c), c.req.valid('json')))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/customers/{id}/loyalty'),
      tags,
      summary: "A customer's points",
      description: 'The balance, lifetime points, tier, and the entries, newest first.',
      request: {
        params: TenantResourceParams,
        query: ListQuery.pick({ limit: true }).extend({ cursor: Cursor.optional() }),
      },
      responses: { 200: json(CustomerLoyalty, 'Their points'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(
        c,
        CustomerLoyalty,
        await loyalty.customerLoyalty(tenantOf(c), c.req.valid('param').id, c.req.valid('query')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/customers/{id}/loyalty/adjustments'),
      tags,
      summary: "Add or take off a customer's points by hand",
      description:
        'Managers, with a note. Repeating the request with the same `id` changes nothing (200).',
      request: { params: TenantResourceParams, ...jsonBody(LoyaltyAdjustment) },
      responses: {
        201: json(CustomerLoyalty, 'Their points'),
        200: json(CustomerLoyalty, 'An adjustment with this id already existed'),
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const { result, created } = await loyalty.adjustPoints(
        tenantOf(c),
        c.req.valid('param').id,
        c.req.valid('json'),
      )
      return send(c, CustomerLoyalty, result, created ? 201 : 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/loyalty'),
      tags: ['Orders'],
      summary: "Spend the customer's points on an order",
      description:
        "An amount off the whole order, paid for with the order's customer's points (rounded up). It's capped at what's left to pay. 422 when they don't have enough (`details.maxMinor` is the most they can take off). The points come back if the discount is removed or the order voided. Repeating the request with the same `id` returns the order unchanged (200).",
      request: { params: TenantResourceParams, ...jsonBody(RedeemPoints) },
      responses: {
        201: json(Order, 'The order with the points discount'),
        200: json(Order, 'A discount with this id already existed'),
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const { order, created } = await loyalty.redeemPoints(
        tenantOf(c),
        c.req.valid('param').id,
        c.req.valid('json'),
      )
      return send(c, Order, order, created ? 201 : 200)
    },
  )
}
