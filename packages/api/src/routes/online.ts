import { createRoute } from '@hono/zod-openapi'
import {
  CancelOnlineOrder,
  Channel,
  CreateChannel,
  OnlineOrderAction,
  Order,
  TenantResourceParams,
  UpdateChannel,
} from '@talajs/contracts'
import * as channels from '../domain/channels.js'
import { cancelOnlineOrder, markPickedUp, markReady } from '../domain/online.js'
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

/** Channels, and the staff's actions on online orders (docs/design/online-ordering.md). */
export function registerOnlineRoutes<E>(app: TalaApp<E>) {
  registerCrud(app, {
    tag: 'Channels',
    path: '/channels',
    noun: 'channel',
    item: Channel,
    create: CreateChannel,
    update: UpdateChannel,
    writeRole: 'MANAGER',
    handlers: {
      list: channels.listChannels,
      get: channels.getChannel,
      create: channels.createChannel,
      update: channels.updateChannel,
      archive: channels.setChannelArchived,
    },
  })

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/channels/{id}/rotate-key'),
      tags: ['Channels'],
      summary: "Replace a channel's key",
      description: 'The old key stops working at once: update the websites that use it.',
      request: { params: TenantResourceParams },
      responses: { 200: json(Channel, 'The channel'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, Channel, await channels.rotateChannelKey(tenantOf(c), c.req.valid('param').id))
    },
  )

  const action = (path: string, summary: string, description: string, run: typeof markReady) =>
    app.openapi(
      createRoute({
        method: 'post',
        path: tenantPath(`/orders/{id}/${path}`),
        tags: ['Orders'],
        summary,
        description,
        request: { params: TenantResourceParams, ...jsonBody(OnlineOrderAction) },
        responses: { 200: json(Order, 'The order'), ...errorResponses },
      }),
      async (c) => {
        requireRole(c, 'STAFF')
        const { id } = c.req.valid('param')
        return send(c, Order, await run(tenantOf(c), id, c.req.valid('json').expectedVersion))
      },
    )
  action(
    'ready',
    'Mark an online order ready',
    'Only once it is paid. The customer is emailed that it is ready for pickup.',
    markReady,
  )
  action(
    'picked-up',
    'Hand over an online order',
    'Completes the order, as any sale: receipt, points and tax document.',
    markPickedUp,
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/cancel-online'),
      tags: ['Orders'],
      summary: 'Cancel an online order',
      description:
        'Closes its checkouts, refunds what was paid through the payment module, puts the stock back and emails the customer the reason.',
      request: { params: TenantResourceParams, ...jsonBody(CancelOnlineOrder) },
      responses: { 200: json(Order, 'The order'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      const { id } = c.req.valid('param')
      return send(c, Order, await cancelOnlineOrder(tenantOf(c), id, c.req.valid('json')))
    },
  )
}
