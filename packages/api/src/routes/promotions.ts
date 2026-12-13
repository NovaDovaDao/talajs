import { createRoute } from '@hono/zod-openapi'
import {
  AddDiscount,
  ApplyCode,
  CreatePromotion,
  Order,
  OrderDiscountParams,
  PaymentPreview,
  PaymentPreviewRequest,
  Promotion,
  TenantResourceParams,
  UpdatePromotion,
} from '@talajs/contracts'
import { addDiscount, removeDiscount } from '../domain/discounts.js'
import * as promotions from '../domain/promotions.js'
import { verifyTerminalPin, verifyWebPin } from '../domain/staff.js'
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

export function registerPromotionRoutes<E>(app: TalaApp<E>) {
  registerCrud(app, {
    tag: 'Promotions',
    path: '/promotions',
    noun: 'promotion',
    item: Promotion,
    create: CreatePromotion,
    update: UpdatePromotion,
    writeRole: 'MANAGER',
    handlers: {
      list: promotions.listPromotions,
      get: promotions.getPromotion,
      create: promotions.createPromotion,
      update: promotions.updatePromotion,
      archive: promotions.setPromotionArchived,
    },
  })

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/payment-preview'),
      tags: ['Orders'],
      summary: 'What paying a certain way would do',
      description:
        'The promotions that apply if the whole balance is paid this way in one payment, and the balance after them. Changes nothing: taking the payment applies them.',
      request: { params: TenantResourceParams, ...jsonBody(PaymentPreviewRequest) },
      responses: { 200: json(PaymentPreview, 'The preview'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const { id } = c.req.valid('param')
      return send(
        c,
        PaymentPreview,
        await promotions.previewPayment(tenantOf(c), id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/discounts'),
      tags: ['Orders'],
      summary: 'Discount a line or the whole order',
      description:
        "An amount or a percentage, with a reason. Staff can go up to the business's limit; above it a manager's register PIN (`approvalPin`) approves, or a manager applies it. Without approval: 403 `approval_required` (with `limitBps`). Repeating the request with the same `id` returns the order unchanged with 200.",
      request: { params: TenantResourceParams, ...jsonBody(AddDiscount) },
      responses: {
        201: json(Order, 'The order with the discount'),
        200: json(Order, 'A discount with this id already existed'),
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const ctx = tenantOf(c)
      const { order, created } = await addDiscount(
        ctx,
        c.req.valid('param').id,
        c.req.valid('json'),
        (storeId, pin) =>
          ctx.terminal
            ? verifyTerminalPin(ctx, ctx.terminal, pin)
            : verifyWebPin(ctx, storeId, pin, c.get('db')),
      )
      return send(c, Order, order, created ? 201 : 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: tenantPath('/orders/{id}/discounts/{discountId}'),
      tags: ['Orders'],
      summary: 'Remove a manual discount, a promo code or points',
      description:
        'Only on open orders. Removing any discount from a code takes the whole code off, with any free item it added. Removing points gives them back. A payment promotion comes off with its payment (cancel the payment) instead.',
      request: { params: OrderDiscountParams },
      responses: { 200: json(Order, 'The order'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const { id, discountId } = c.req.valid('param')
      return send(c, Order, await removeDiscount(tenantOf(c), id, discountId, {}))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/codes'),
      tags: ['Orders'],
      summary: 'Apply a promo code',
      description:
        "Case doesn't matter. Entering a code that's already on the order changes nothing. 404 for an unknown code; 422 with `details.reason` when it doesn't apply (`min_subtotal`, `contains`, `ended`, …); 409 when it's used up.",
      request: { params: TenantResourceParams, ...jsonBody(ApplyCode) },
      responses: { 200: json(Order, 'The order with the code'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const { id } = c.req.valid('param')
      return send(c, Order, await promotions.applyCode(tenantOf(c), id, c.req.valid('json')))
    },
  )
}
