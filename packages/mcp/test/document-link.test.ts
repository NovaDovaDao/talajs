import { env } from 'cloudflare:workers'
import type { Order } from '@talajs/contracts'
import { expect, it } from 'vitest'
import { readTools } from '../src/tools/read.js'
import { business, call, connect, db, mcpClient, person } from './helpers.js'

/** The link to a sale's tax document is the key to it: an assistant never gets it. */
it('V5 get_order and list_orders leave out the link to the tax document', async () => {
  const b = await business()
  const order = (
    await b.op('POST', '/orders', {
      storeId: b.store.id,
      lines: [{ name: 'Gift card', unitPriceMinor: 500 }],
    })
  ).json
  const token = '0123456789abcdef'.repeat(2)
  const client = db(env)
  await client.client.order.update({ where: { id: order.id }, data: { documentToken: token } })
  await client.dispose()

  const assistant = await mcpClient(await connect(await person([b.tenantId])))
  const one = await call(assistant, 'get_order', { id: order.id })
  expect(one.data.id).toBe(order.id)
  const list = await call(assistant, 'list_orders')
  expect(list.data.results).toHaveLength(1)
  expect(JSON.stringify([one, list])).not.toContain(token)

  // Also when the API's answer has the link, as it does where the business issues documents.
  const tool = readTools.find((t) => t.name === 'get_order')
  const answer = await tool?.run(
    {
      stores: [b.store],
      get: async () =>
        ({
          ...order,
          documentPage: { url: `https://pos.example.test/documents/${token}`, language: 'es' },
        }) satisfies Order,
    } as never,
    { id: order.id } as never,
  )
  expect(answer).toMatchObject({ id: order.id })
  expect(JSON.stringify(answer)).not.toContain(token)
})
