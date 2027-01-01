// Order changes at the same time in one Worker. Each request must use only its own database work:
// workerd refuses a query that one request sends on the connection of another, and the order then
// stays locked. packages/db/src/batch-loader.test.ts looks at the cause without a database.

import { env, exports } from 'cloudflare:workers'
import { type Order, type Store, type Tenant, uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { beforeAll, describe, expect, it } from 'vitest'

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const GROUPS = 20
const ANSWER_LIMIT_MS = 4000
const LOCK_LIMIT_MS = 3000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function send(method: string, path: string, body: unknown) {
  return exports.default.fetch(`http://example.com/tala/v1/tenants${path}`, {
    method,
    headers: { authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function create<T>(path: string, body: unknown): Promise<T> {
  const res = await send('POST', path, body)
  expect(res.status).toBe(201)
  return res.json()
}

/** Runs one query on a connection of its own. */
async function one<T>(query: (db: ReturnType<typeof createDb>) => Promise<T[]>): Promise<T> {
  const db = createDb({ url: env.HYPERDRIVE.connectionString, driver: 'pg' })
  try {
    const [row] = await query(db)
    if (!row) throw new Error('The query returned no row')
    return row
  } finally {
    await db.dispose()
  }
}

describe('order changes at the same time', () => {
  let orders: string
  let orderIds: string[]

  beforeAll(async () => {
    const tenant = await create<Tenant>('', {
      name: 'Example Café',
      slug: `concurrent-${uuidv7()}`,
      defaultCurrency: 'USD',
      ownerSubject: 'ops@example.com',
    })
    const store = await create<Store>(`/${tenant.id}/stores`, {
      name: 'Main',
      slug: 'main',
      currency: 'USD',
    })
    orders = `/${tenant.id}/orders`
    orderIds = []
    for (let i = 0; i < 3; i++) {
      orderIds.push((await create<Order>(orders, { storeId: store.id })).id)
    }
    // The first request also loads the Worker, which can take more than the 10 s of a hook.
  }, 30_000)

  /** The status of the answer, or why there is none. */
  const change = (id: string, note: string) =>
    Promise.race([
      send('PATCH', `${orders}/${id}`, { note }).then(
        async (res) => {
          await res.text()
          return res.status
        },
        (error) => String(error),
      ),
      sleep(ANSWER_LIMIT_MS).then(() => 'no answer'),
    ])

  it.each([2, 3])('B3 groups of %i all succeed, and no lock stays', async (size) => {
    const { started } = await one<{ started: Date }>(
      (db) => db.client.$queryRaw`SELECT clock_timestamp() AS started`,
    )
    const faults: string[] = []
    // Each later group would wait for the same locks: one group with a fault is enough.
    for (let group = 1; group <= GROUPS && faults.length === 0; group++) {
      const answers = await Promise.all(
        orderIds.slice(0, size).map((id) => change(id, `Group ${group}`)),
      )
      for (const answer of answers) {
        if (answer !== 200) faults.push(`Group ${group}: ${answer}`)
      }
    }
    // Only the sessions of this test: the tests of other files use the same database.
    await sleep(LOCK_LIMIT_MS)
    const { locks } = await one<{ locks: number }>(
      (db) => db.client.$queryRaw`
        SELECT count(*)::int AS locks FROM pg_stat_activity
        WHERE datname = current_database() AND backend_start >= ${started}
          AND state = 'idle in transaction'
          AND state_change <= clock_timestamp() - ${LOCK_LIMIT_MS} * interval '1 millisecond'`,
    )
    expect({ faults, locks }).toEqual({ faults: [], locks: 0 })
  })
})
