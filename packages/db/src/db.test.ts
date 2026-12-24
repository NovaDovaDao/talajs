import { uuidv7 } from '@talajs/contracts'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb, type TalaDb } from './index.node.js'
import { migrate } from './migrate.js'
import { query, resetTalaSchema, TEST_URL } from './test/db.js'

/** The Postgres backend serving this query: which connection it went over. */
async function backend(db: TalaDb): Promise<number> {
  const rows = await db.client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
  const pid = rows[0]?.pid
  if (pid === undefined) throw new Error('no pid')
  return pid
}

/** Connections to the test database other than the one asking. */
async function openConnections(): Promise<number> {
  const rows = await query<{ n: string }>(
    'SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()',
  )
  return Number(rows[0]?.n)
}

function newTenant() {
  const id = uuidv7()
  return { id, name: id, slug: id, defaultCurrency: 'USD' }
}

describe('createDb: one shared client, a connection per TalaDb', () => {
  beforeAll(async () => {
    await resetTalaSchema()
    await migrate({ url: TEST_URL })
  })

  it('opens no connection until the first query, and closes it on dispose', async () => {
    const before = await openConnections()
    const db = createDb({ url: TEST_URL })
    expect(await openConnections()).toBe(before)
    const first = await backend(db)
    expect(await backend(db)).toBe(first)
    expect(await openConnections()).toBe(before + 1)
    await db.dispose()
    expect(await openConnections()).toBe(before)
  })

  it('keeps each TalaDb on its own connection, even when they run at once', async () => {
    const a = createDb({ url: TEST_URL })
    const b = createDb({ url: TEST_URL })
    try {
      const [pa, pb] = await Promise.all([backend(a), backend(b)])
      expect(pa).not.toBe(pb)
      // Batched lookups from both, in the same tick, still answer each caller.
      const [ta, tb] = [newTenant(), newTenant()]
      await a.client.tenant.create({ data: ta })
      await b.client.tenant.create({ data: tb })
      const found = await Promise.all([
        a.client.tenant.findUnique({ where: { id: ta.id } }),
        b.client.tenant.findUnique({ where: { id: tb.id } }),
        a.forTenant(ta.id).tenant.findFirst(),
      ])
      expect(found.map((t) => t?.id)).toEqual([ta.id, tb.id, ta.id])
    } finally {
      await Promise.all([a.dispose(), b.dispose()])
    }
  })

  it('commits and rolls back interactive transactions, inside run() or not', async () => {
    const db = createDb({ url: TEST_URL })
    const before = await openConnections()
    try {
      const [kept, dropped, outside] = [newTenant(), newTenant(), newTenant()]
      await db.run(() => db.client.$transaction((tx) => tx.tenant.create({ data: kept })))
      await expect(
        db.run(() =>
          db.client.$transaction(async (tx) => {
            await tx.tenant.create({ data: dropped })
            throw new Error('nope')
          }),
        ),
      ).rejects.toThrow('nope')
      // Outside run(), the transaction gets a connection of its own and closes it at the end.
      await db.client.$transaction((tx) => tx.tenant.create({ data: outside }))
      const ids = (
        await db.client.tenant.findMany({
          where: { id: { in: [kept.id, dropped.id, outside.id] } },
        })
      ).map((t) => t.id)
      expect(ids.sort()).toEqual([kept.id, outside.id].sort())
      await db.dispose()
      expect(await openConnections()).toBe(before)
    } finally {
      await db.dispose()
    }
  })

  it('builds a private client with reuse: false', async () => {
    const db = createDb({ url: TEST_URL, reuse: false })
    try {
      expect(await backend(db)).toBeTypeOf('number')
    } finally {
      await db.dispose()
    }
  })
})
