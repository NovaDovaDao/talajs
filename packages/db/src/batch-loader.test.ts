// Requests that one Worker handles at the same time must not send each other's queries. Workers
// refuse that; Node doesn't, so these tests look at who sent each query and on whose connection.
// The drivers are false ones: no database. Run this file at each Prisma update.
import { uuidv7 } from '@talajs/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCreateDb, type PrismaClientConstructor } from './db.js'
import { PrismaClient } from './generated/node/client.js'
import { createDb, type DbDriver, type TalaDb } from './index.node.js'

interface SentQuery {
  /** The request whose code sent the query. */
  from: string | undefined
  /** The request that owns the connection. */
  on: string | undefined
  sql: string
}

const fake = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  const request = new AsyncLocalStorage<string>()
  const state = { sent: [] as SentQuery[], silent: undefined as string | undefined }

  function driver(adapterName: string) {
    return class {
      readonly provider = 'postgres'
      readonly adapterName = adapterName
      // createDb() makes one of these for each TalaDb, in the request that owns it.
      readonly #owner = request.getStore()

      async connect() {
        const on = this.#owner
        const send = async (query: { sql: string }) => {
          state.sent.push({ from: request.getStore(), on, sql: query.sql })
          if (on !== undefined && on === state.silent) await new Promise(() => {})
        }
        const queries = {
          provider: 'postgres',
          adapterName,
          queryRaw: async (query: { sql: string }) => {
            await send(query)
            return { columnNames: ['id'], columnTypes: [7], rows: [] }
          },
          executeRaw: async (query: { sql: string }) => {
            await send(query)
            return 1
          },
        }
        return {
          ...queries,
          executeScript: async () => {},
          getConnectionInfo: () => ({ supportsRelationJoins: true }),
          startTransaction: async () => ({
            ...queries,
            options: { usePhantomQuery: false },
            commit: async () => {},
            rollback: async () => {},
          }),
          dispose: async () => {},
        }
      }
    }
  }
  return { request, state, driver }
})

vi.mock('@prisma/adapter-pg', () => ({ PrismaPg: fake.driver('pg') }))
vi.mock('@prisma/adapter-neon', () => ({ PrismaNeon: fake.driver('neon') }))

const url = 'postgresql://localhost/no_database'

/** Runs `work` as the request `name`, with its own `TalaDb`, as Tala's request handlers do. */
function asRequest<T>(name: string, driver: DbDriver, work: (db: TalaDb) => Promise<T>) {
  return fake.request.run(name, async () => {
    const db = createDb({ url, driver })
    return db.run(() => work(db))
  })
}

/** Who sent each query, and on whose connection, sorted by request. */
const senders = (queries: SentQuery[]) =>
  queries
    .map(({ from, on }) => ({ from, on }))
    .sort((a, b) => String(a.from).localeCompare(String(b.from)))

// Prisma sends COMMIT through the driver as if it were a query: count it apart.
const sentQueries = () => senders(fake.state.sent.filter((q) => q.sql !== 'COMMIT'))
const sentCommits = () => senders(fake.state.sent.filter((q) => q.sql === 'COMMIT'))

/** `count` queries from each request, each on the connection of that request. */
const own = (names: string[], count: number) =>
  names.flatMap((name) => Array.from({ length: count }, () => ({ from: name, on: name })))

beforeEach(() => {
  fake.state.sent = []
  fake.state.silent = undefined
})

describe.each<DbDriver>(['pg', 'neon'])('requests at the same time, %s driver', (driver) => {
  describe.each([{ names: ['A', 'B'] }, { names: ['A', 'B', 'C'] }])('$names', ({ names }) => {
    const together = (work: (db: TalaDb) => Promise<unknown>) =>
      Promise.all(names.map((name) => asRequest(name, driver, work)))

    it('A1 each request sends its own read', async () => {
      await together((db) => db.client.tenant.findUnique({ where: { id: uuidv7() } }))
      expect(sentQueries()).toEqual(own(names, 1))
    })

    it('A2 each request sends its own read of a business', async () => {
      await together((db) => db.forTenant(uuidv7()).order.findUnique({ where: { id: uuidv7() } }))
      expect(sentQueries()).toEqual(own(names, 1))
    })

    it('A3 each request sends all the queries of its transaction', async () => {
      await together((db) =>
        db.forTenant(uuidv7()).$transaction(async (tx) => {
          const where = { id: uuidv7() }
          await tx.order.findFirst({ where })
          await tx.order.updateMany({ where, data: { note: 'No sugar' } })
        }),
      )
      expect(sentQueries()).toEqual(own(names, 2))
      expect(sentCommits()).toEqual(own(names, 1))
    })
  })

  it('A4 each request sends its own transaction from a list', async () => {
    const names = ['A', 'B']
    await Promise.all(
      names.map((name) =>
        asRequest(name, driver, (db) =>
          db.client.$transaction([
            db.client.tenant.findUnique({ where: { id: uuidv7() } }),
            db.client.tenant.findFirst(),
          ]),
        ),
      ),
    )
    expect(sentQueries()).toEqual(own(names, 2))
    expect(sentCommits()).toEqual(own(names, 1))
  })

  it('C1 a request gets its answer when the connection of another never answers', async () => {
    fake.state.silent = 'A'
    const read = (db: TalaDb) => db.client.tenant.findUnique({ where: { id: uuidv7() } })
    void asRequest('A', driver, read)
    const answer = asRequest('B', driver, read).then(() => 'answer')
    const limit = new Promise((resolve) => setTimeout(resolve, 1000, 'no answer after 1 s'))
    expect(await Promise.race([answer, limit])).toBe('answer')
  })
})

describe('the shared Prisma client', () => {
  it.each([
    ['no original client', {}],
    ['no request handler', { _originalClient: {} }],
    ['no log emitter', { _originalClient: { _requestHandler: {} } }],
  ])('E2 stops with a clear error when Prisma has %s', (_, parts) => {
    class OtherClient {
      constructor() {
        Object.assign(this, parts)
      }
      $extends() {
        return this
      }
    }
    const createOtherDb = makeCreateDb(OtherClient as unknown as PrismaClientConstructor)
    expect(() => createOtherDb({ url, driver: 'pg' })).toThrow(
      'This version of @prisma/client does not work with @talajs/db. Remove your override of @prisma/client, then install again.',
    )
  })

  it('D1 is constructed one time for 3 requests', async () => {
    let constructed = 0
    class CountedClient extends PrismaClient {
      constructor(options: ConstructorParameters<PrismaClientConstructor>[0]) {
        super(options)
        constructed++
      }
    }
    const createCountedDb = makeCreateDb(CountedClient)
    for (const name of ['A', 'B', 'C']) {
      await fake.request.run(name, async () => {
        const db = createCountedDb({ url, driver: 'pg' })
        // A Prisma query starts when it is awaited: await it inside the request.
        await db.client.tenant.findUnique({ where: { id: uuidv7() } })
      })
    }
    expect(sentQueries()).toEqual(own(['A', 'B', 'C'], 1))
    expect(constructed).toBe(1)
  })
})
