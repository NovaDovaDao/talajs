import { AsyncLocalStorage } from 'node:async_hooks'
import { PrismaNeon } from '@prisma/adapter-neon'
import { PrismaPg } from '@prisma/adapter-pg'
import type { SqlDriverAdapterFactory } from '@prisma/client/runtime/client'
import type { PrismaClient } from './generated/node/client.js'
import { scopeToTenant, type TenantDb } from './tenant.js'

/**
 * - `neon`: Neon serverless driver over a per-request WebSocket pool. Supports interactive
 *   transactions; holds no connection once the request ends, so the compute can scale to zero.
 * - `pg`: node-postgres. Use with Cloudflare Hyperdrive (requires `nodejs_compat`), local
 *   Postgres, or any non-Neon host.
 *
 * Neon's HTTP mode is deliberately not offered: it cannot run transactions, which order
 * commit and payment processing require.
 */
export type DbDriver = 'neon' | 'pg'

export interface CreateDbOptions {
  /** Postgres connection string (for Hyperdrive, `env.HYPERDRIVE.connectionString`). */
  url: string
  /** Defaults to `neon` for `*.neon.tech` hosts and `pg` otherwise. */
  driver?: DbDriver
  /**
   * Share one Prisma client per isolate for this `url` and `driver` (the default). Each `TalaDb`
   * still gets its own batch loader, and its own connection, opened on its first query and closed
   * by `dispose()`. `false` builds a private client every time, as Tala did before 0.22: much
   * slower to start.
   */
  reuse?: boolean
}

export interface TalaDb {
  /** Unscoped client. Only for system work (webhook ingestion, tenant provisioning, migrations of data). */
  readonly client: PrismaClient
  /** A client that can only see and write rows belonging to `tenantId`. */
  forTenant(tenantId: string): TenantDb
  /**
   * Run `fn` with this database's connection as the current one, so interactive transactions
   * started inside it use that connection too. Queries through `client` and `forTenant()` use it
   * either way; outside `run`, a transaction opens a connection of its own.
   */
  run<T>(fn: () => T): T
  /** Close this database's connection, if a query opened one. In a Worker, pass to `ctx.waitUntil(db.dispose())`. */
  dispose(): Promise<void>
}

export function detectDriver(url: string): DbDriver {
  try {
    return new URL(url).hostname.endsWith('.neon.tech') ? 'neon' : 'pg'
  } catch {
    return 'pg'
  }
}

export type PrismaClientConstructor = new (options: {
  adapter: SqlDriverAdapterFactory
}) => PrismaClient

type Adapter = Awaited<ReturnType<SqlDriverAdapterFactory['connect']>>
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>

function adapterFactory(driver: DbDriver, url: string): SqlDriverAdapterFactory {
  return driver === 'neon'
    ? new PrismaNeon({ connectionString: url })
    : new PrismaPg({ connectionString: url })
}

/** One `TalaDb`'s connection: a driver pool, opened on the first query. */
class Connection {
  #adapter: Promise<Adapter> | undefined
  constructor(private readonly factory: SqlDriverAdapterFactory) {}

  get(): Promise<Adapter> {
    this.#adapter ??= this.factory.connect()
    return this.#adapter
  }

  async dispose(): Promise<void> {
    const adapter = this.#adapter
    this.#adapter = undefined
    if (adapter) await (await adapter).dispose()
  }
}

/**
 * Building a Prisma client is the expensive part of a request on Workers: each new client parses
 * the whole schema in Prisma's WebAssembly query compiler and starts with no compiled queries.
 * So the client is built once per isolate and kept, with a driver adapter that owns no
 * connection itself. Each query goes to the connection of the `TalaDb` it was made through,
 * found with `AsyncLocalStorage`: Workers don't allow a socket opened by one request to be used
 * by another, so connections stay per request.
 */
const current = new AsyncLocalStorage<Connection>()

/** Opens a connection just for `fn`, for queries made outside any `TalaDb`. */
async function withOwnConnection<T>(
  factory: SqlDriverAdapterFactory,
  fn: (adapter: Adapter) => Promise<T>,
): Promise<T> {
  const connection = new Connection(factory)
  try {
    return await fn(await connection.get())
  } finally {
    await connection.dispose()
  }
}

/** A transaction on a connection opened for it, closed when it commits or rolls back. */
async function ownTransaction(
  factory: SqlDriverAdapterFactory,
  isolationLevel: Parameters<Adapter['startTransaction']>[0],
): Promise<Transaction> {
  const connection = new Connection(factory)
  let tx: Transaction
  try {
    tx = await (await connection.get()).startTransaction(isolationLevel)
  } catch (error) {
    await connection.dispose()
    throw error
  }
  // commit() and rollback() are Prisma's "transaction is over" hooks (the SQL COMMIT or ROLLBACK
  // has already run): release the driver's connection, then close the pool opened for it.
  const end = (hook: () => Promise<void>) => async () => {
    try {
      await hook()
    } finally {
      await connection.dispose()
    }
  }
  return {
    provider: tx.provider,
    adapterName: tx.adapterName,
    options: tx.options,
    queryRaw: (query) => tx.queryRaw(query),
    executeRaw: (query) => tx.executeRaw(query),
    commit: end(() => tx.commit()),
    rollback: end(() => tx.rollback()),
    ...(tx.createSavepoint && { createSavepoint: tx.createSavepoint.bind(tx) }),
    ...(tx.rollbackToSavepoint && { rollbackToSavepoint: tx.rollbackToSavepoint.bind(tx) }),
    ...(tx.releaseSavepoint && { releaseSavepoint: tx.releaseSavepoint.bind(tx) }),
  } satisfies Transaction
}

function routingAdapter(factory: SqlDriverAdapterFactory): SqlDriverAdapterFactory {
  const adapter: Adapter = {
    provider: factory.provider,
    adapterName: factory.adapterName,
    queryRaw: async (query) => {
      const connection = current.getStore()
      if (connection) return (await connection.get()).queryRaw(query)
      return withOwnConnection(factory, (a) => a.queryRaw(query))
    },
    executeRaw: async (query) => {
      const connection = current.getStore()
      if (connection) return (await connection.get()).executeRaw(query)
      return withOwnConnection(factory, (a) => a.executeRaw(query))
    },
    executeScript: async (script) => {
      const connection = current.getStore()
      if (connection) return (await connection.get()).executeScript(script)
      return withOwnConnection(factory, (a) => a.executeScript(script))
    },
    startTransaction: async (isolationLevel) => {
      const connection = current.getStore()
      if (connection) return (await connection.get()).startTransaction(isolationLevel)
      return ownTransaction(factory, isolationLevel)
    },
    // What both drivers report when no schema option is given, without connecting to ask.
    getConnectionInfo: () => ({ supportsRelationJoins: true }),
    // The shared client holds no connection; each TalaDb closes its own.
    dispose: async () => {},
  }
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    connect: async () => adapter,
  }
}

/** The private parts of a Prisma client that `ownLoader` uses. */
interface RequestHandler {
  logEmitter?: unknown
  constructor: new (client: PrismaClient, logEmitter: unknown) => RequestHandler
}
interface PrismaInternals {
  _originalClient?: PrismaClient & { _requestHandler?: RequestHandler }
}

/**
 * The shared client, with a batch loader of its own. Prisma puts `findUnique` queries, and all
 * queries in a transaction, in one list for each client, and one timer sends the list. With one
 * list for all requests, the timer of request A also sends the queries of request B, on a
 * connection that A may not use: B then fails, or waits without end and keeps its order locked.
 *
 * Prisma has no public option for this, so it uses private parts: `_originalClient`, and its
 * `_requestHandler` (which makes the batch loader) with its constructor and `logEmitter`. That is
 * why the Prisma version is exact. `batch-loader.test.ts` finds a Prisma that works differently:
 * run it at each Prisma update. Why not a client for each request: docs/design/worker-cpu.md.
 */
function ownLoader(shared: PrismaClient): PrismaClient {
  const original = (shared as unknown as PrismaInternals)._originalClient
  const handler = original?._requestHandler
  if (!original || !handler?.logEmitter) {
    throw new Error(
      'This version of @prisma/client does not work with @talajs/db. Remove your override of @prisma/client, then install again.',
    )
  }
  const own: PrismaClient = Object.create(original)
  // $extends() starts from _originalClient, so the clients of forTenant() get this loader too.
  Object.defineProperty(own, '_originalClient', { value: own })
  Object.defineProperty(own, '_requestHandler', {
    value: new handler.constructor(own, handler.logEmitter),
  })
  return own
}

/** Internal: binds createDb to the runtime-specific generated client. */
export function makeCreateDb(Client: PrismaClientConstructor) {
  const shared = new Map<string, PrismaClient>()

  function sharedClient(driver: DbDriver, url: string): PrismaClient {
    const key = `${driver}\n${url}`
    let client = shared.get(key)
    if (!client) {
      client = new Client({ adapter: routingAdapter(adapterFactory(driver, url)) })
      shared.set(key, client)
    }
    return client
  }

  return function createDb(options: CreateDbOptions): TalaDb {
    const driver = options.driver ?? detectDriver(options.url)
    if (options.reuse === false) {
      const client = new Client({ adapter: adapterFactory(driver, options.url) })
      return {
        client,
        forTenant: (tenantId) => scopeToTenant(client, tenantId),
        run: (fn) => fn(),
        dispose: () => client.$disconnect(),
      }
    }

    const connection = new Connection(adapterFactory(driver, options.url))
    const client = ownLoader(sharedClient(driver, options.url)).$extends({
      name: 'tala-connection',
      query: {
        // query() is lazy: await it inside the scope so the work starts there.
        $allOperations: ({ args, query }) => current.run(connection, async () => await query(args)),
      },
    }) as unknown as PrismaClient
    return {
      client,
      forTenant: (tenantId) => scopeToTenant(client, tenantId),
      run: (fn) => current.run(connection, fn),
      dispose: () => connection.dispose(),
    }
  }
}
