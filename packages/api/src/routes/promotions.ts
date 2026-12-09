import { createRoute } from '@hono/zod-openapi'
import {
  CreatePromotion,
  PaymentPreview,
  PaymentPreviewRequest,
  Promotion,
  TenantResourceParams,
  UpdatePromotion,
} from '@talajs/contracts'
import * as promotions from '../domain/promotions.js'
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
}
