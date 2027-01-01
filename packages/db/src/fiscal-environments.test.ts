import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'
import { query, resetTalaSchema, TEST_URL } from './test/db.js'

const shipped = fileURLToPath(new URL('../migrations/', import.meta.url))
const NAME = '0027_fiscal_environments'

const tenantId = randomUUID()
const storeId = randomUUID()

/** A document as `@talajs/dte-sv` (or another adapter) stored it. */
async function insert(row: {
  kind: string
  document: unknown
  production?: boolean
  status?: string
}) {
  const id = randomUUID()
  const given = row.production !== undefined
  await query(
    `INSERT INTO tala.fiscal_document
       (id, tenant_id, store_id, kind, external_id, document, status, issued_at, updated_at
        ${given ? ', production' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, $7::tala.fiscal_status, now(), now()${given ? ', $8' : ''})`,
    [
      id,
      tenantId,
      storeId,
      row.kind,
      id.toUpperCase(),
      JSON.stringify(row.document),
      row.status ?? 'ACCEPTED',
      ...(given ? [row.production] : []),
    ],
  )
  return id
}

const production = async (id: string) =>
  (
    await query<{ production: boolean }>(
      'SELECT production FROM tala.fiscal_document WHERE id = $1',
      [id],
    )
  )[0]?.production

const sv = (ambiente?: string) => ({
  identificacion: { tipoDte: '01', ...(ambiente === undefined ? {} : { ambiente }) },
})

describe('migration 0027', () => {
  const old: Record<string, string> = {}

  beforeAll(async () => {
    await resetTalaSchema()
    // A database of the release before: every migration up to 0026.
    const dir = await mkdtemp(join(tmpdir(), 'tala-migrations-'))
    await cp(shipped, dir, { recursive: true })
    await rm(join(dir, `${NAME}.sql`))
    await migrate({ url: TEST_URL, migrationsDir: dir })
    await rm(dir, { recursive: true })

    await query(
      `INSERT INTO tala.tenant (id, name, slug, default_currency, updated_at)
       VALUES ($1, 'Test Café', 'test-cafe', 'USD', now())`,
      [tenantId],
    )
    await query(
      `INSERT INTO tala.store (id, tenant_id, name, slug, currency, timezone, updated_at)
       VALUES ($1, $2, 'Main', 'main', 'USD', 'UTC', now())`,
      [storeId, tenantId],
    )
    old.testSaysProduction = await insert({
      kind: 'sv:01',
      document: sv('00'),
      production: true,
      status: 'PENDING',
    })
    old.productionSaysTest = await insert({
      kind: 'sv:03',
      document: sv('01'),
      production: false,
    })
    old.eventSaysTest = await insert({
      kind: 'sv:invalidation',
      document: sv('01'),
      production: false,
    })
    old.testRight = await insert({ kind: 'sv:01', document: sv('00'), production: false })
    old.productionRight = await insert({ kind: 'sv:01', document: sv('01'), production: true })
    old.unknown = await insert({ kind: 'sv:01', document: sv(), production: true })
    old.odd = await insert({ kind: 'sv:01', document: sv('99'), production: true })
    old.otherAdapter = await insert({ kind: 'other:01', document: sv('00'), production: true })

    expect(await migrate({ url: TEST_URL })).toContain(NAME)
  })
  afterAll(() => resetTalaSchema())

  it('A2 corrects the environment of old documents from the document itself', async () => {
    const after = Object.fromEntries(
      await Promise.all(Object.entries(old).map(async ([k, id]) => [k, await production(id)])),
    )
    expect(after).toEqual({
      testSaysProduction: false,
      productionSaysTest: true,
      eventSaysTest: true,
      testRight: false,
      productionRight: true,
      // No environment in the document, or not one of this adapter's: the record keeps its value.
      unknown: true,
      odd: true,
      otherAdapter: true,
    })
  })

  it('A3 refuses a document without an environment', async () => {
    await expect(insert({ kind: 'sv:01', document: sv('00') })).rejects.toThrow(
      /null value in column "production"/,
    )
  })

  it('D6 refuses to close a production document, and closes a test one', async () => {
    const close = (id: string | undefined) =>
      query("UPDATE tala.fiscal_document SET status = 'CLOSED' WHERE id = $1", [id])
    await expect(close(old.productionRight)).rejects.toThrow(/fiscal_document_closed_is_test/)
    await expect(
      insert({ kind: 'sv:01', document: sv('01'), production: true, status: 'CLOSED' }),
    ).rejects.toThrow(/fiscal_document_closed_is_test/)
    await close(old.testRight)
    await expect(
      query('UPDATE tala.fiscal_document SET production = true WHERE id = $1', [old.testRight]),
    ).rejects.toThrow(/fiscal_document_closed_is_test/)
  })
})
