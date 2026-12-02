import { env } from 'cloudflare:workers'
import { createTalaApp, sweepCheckouts } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { describe, expect, it } from 'vitest'
import { WOMPI_TOKEN_URL, wompi, wompiSignature } from '../src/index.js'

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const WEBHOOK = 'https://cafe.example/tala/v1/webhooks/wompi'

interface FakeLink {
  idEnlace: number
  urlEnlace: string
  usable: boolean
  body: Record<string, any>
  transacciones: {
    idTransaccion: string
    esAprobada: boolean
    esReal: boolean
    codigoAutorizacion: string
    monto: number
  }[]
}

/** Wompi's API in memory: sign-in, business data, payment links. */
function fakeWompi() {
  const secrets = new Map<string, string>() // appId → apiSecret
  const links = new Map<number, FakeLink>()
  const calls: string[] = []
  let next = 1000
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const handler = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.href === WOMPI_TOKEN_URL) {
      const form = new URLSearchParams(String(init?.body))
      const ok =
        form.get('grant_type') === 'client_credentials' &&
        form.get('audience') === 'wompi_api' &&
        secrets.get(form.get('client_id') ?? '') === form.get('client_secret')
      if (!ok) return json({ error: 'invalid_client' }, 400)
      return json({
        access_token: `tok:${form.get('client_id')}`,
        expires_in: 3600,
        token_type: 'Bearer',
      })
    }
    const auth = new Headers(init?.headers).get('authorization') ?? ''
    const appId = auth.replace('Bearer tok:', '')
    if (!secrets.has(appId)) return json({}, 401)
    calls.push(`${method} ${url.pathname}`)
    if (method === 'GET' && url.pathname === '/Aplicativo') {
      return json({ idAplicativo: appId, nombre: 'Corner Café', estaProductivo: false })
    }
    if (method === 'POST' && url.pathname === '/EnlacePago') {
      const body = JSON.parse(String(init?.body))
      const idEnlace = next++
      const link = {
        idEnlace,
        urlEnlace: `https://lk.wompi.sv/${idEnlace}`,
        usable: true,
        body,
        transacciones: [],
      }
      links.set(idEnlace, link)
      return json({
        idEnlace,
        urlEnlace: link.urlEnlace,
        urlQrCodeEnlace: 'https://qr',
        estaProductivo: false,
      })
    }
    const m = /^\/EnlacePago\/(\d+)(\/desactivar)?$/.exec(url.pathname)
    const link = m ? links.get(Number(m[1])) : undefined
    if (!link) return json({}, 404)
    if (method === 'PUT' && m?.[2]) link.usable = false
    return json({
      idEnlace: link.idEnlace,
      urlEnlace: link.urlEnlace,
      usable: link.usable,
      transaccionCompra: link.transacciones.find((t) => t.esAprobada) ?? null,
      transacciones: link.transacciones,
    })
  }) as typeof fetch
  return {
    fetch: handler,
    links,
    calls,
    account(appId: string, apiSecret: string) {
      secrets.set(appId, apiSecret)
    },
    /** The customer pays on the link's page. */
    pay(idEnlace: number, { approved = true, monto }: { approved?: boolean; monto?: number } = {}) {
      const link = links.get(idEnlace) as FakeLink
      const t = {
        idTransaccion: crypto.randomUUID(),
        esAprobada: approved,
        esReal: false,
        codigoAutorizacion: approved ? '270015' : '',
        monto: monto ?? link.body.monto,
      }
      link.transacciones.push(t)
      return t
    },
  }
}

const fake = fakeWompi()
const adapter = wompi({ webhookUrl: WEBHOOK, fetch: fake.fetch })
const app = createTalaApp<Cloudflare.Env>({
  db: (e) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' }),
  auth: serviceToken({ token: SERVICE }),
  payments: [adapter],
  encryptionKey: KEY,
})

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const h: Record<string, string> = { authorization: `Bearer ${SERVICE}`, ...headers }
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json'
  const res = await app.request(
    path,
    {
      method,
      headers: h,
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    },
    env,
  )
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

/** A business with a $4.50 latte and Wompi set up with its own App ID and secret. */
async function business() {
  const t = await call('POST', '/v1/tenants', {
    name: 'Corner Café',
    slug: `c-${uuidv7()}`,
    defaultCurrency: 'USD',
    ownerSubject: 'owner',
  })
  const base = `/v1/tenants/${t.body.id}`
  const store = (
    await call('POST', `${base}/stores`, { name: 'Main', slug: 'main', currency: 'USD' })
  ).body
  const item = (
    await call('POST', `${base}/items`, {
      name: 'Latte',
      variants: [{ name: 'Regular', priceMinor: 450 }],
    })
  ).body
  const appId = `app-${uuidv7()}`
  const apiSecret = `secret-${uuidv7()}`
  fake.account(appId, apiSecret)
  return { tenantId: t.body.id as string, base, store, item, appId, apiSecret }
}

async function connected() {
  const b = await business()
  const setup = await call('PUT', `${b.base}/payment-modules/wompi`, {
    settings: { appId: b.appId, apiSecret: b.apiSecret },
  })
  expect(setup.status, JSON.stringify(setup.body)).toBe(200)
  return b
}

async function waitingPayment(b: Awaited<ReturnType<typeof connected>>) {
  const order = (
    await call('POST', `${b.base}/orders`, {
      storeId: b.store.id,
      lines: [{ variantId: b.item.variants[0].id }],
    })
  ).body
  const res = await call('POST', `${b.base}/orders/${order.id}/payments`, {
    id: uuidv7(),
    method: 'CARD',
    provider: 'wompi',
    amountMinor: 450,
    tipMinor: 50,
  })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  const payment = res.body.payments[0]
  return { order, payment, idEnlace: Number(payment.externalId) }
}

const webhook = async (body: object, secret: string | null) => {
  const raw = JSON.stringify(body)
  return call('POST', '/v1/webhooks/wompi', raw, {
    'content-type': 'application/json',
    ...(secret ? { wompi_hash: await wompiSignature(raw, secret) } : {}),
  })
}
const notice = (paymentId: string, idEnlace: number) => ({
  IdTransaccion: crypto.randomUUID(),
  ResultadoTransaccion: 'ExitosaAprobada',
  Monto: 5,
  EnlacePago: { Id: idEnlace, IdentificadorEnlaceComercio: paymentId, NombreProducto: 'Order' },
})

describe('setup', () => {
  it("checks the business's credentials and never shows the secret", async () => {
    const b = await business()
    const wrong = await call('PUT', `${b.base}/payment-modules/wompi`, {
      settings: { appId: b.appId, apiSecret: 'nope' },
    })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error.message).toMatch(/App ID and API Secret/)

    const ok = await call('PUT', `${b.base}/payment-modules/wompi`, {
      settings: { appId: b.appId, apiSecret: b.apiSecret },
    })
    expect(ok.body).toMatchObject({
      status: 'READY',
      available: true,
      refundsAtProvider: true,
      details: { business: 'Corner Café', mode: 'test' },
    })
    expect(ok.body.message).toMatch(/Test mode/)
    expect(JSON.stringify(ok.body)).not.toContain(b.apiSecret)
  })
})

describe('paying with a Wompi link', () => {
  it('creates a link for the amount and settles when Wompi says it is paid', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    expect(payment.status).toBe('PENDING')
    expect(fake.links.get(idEnlace)?.body).toMatchObject({
      identificadorEnlaceComercio: payment.id,
      monto: 5, // $4.50 + $0.50 tip, in dollars
      nombreProducto: `Order ${order.number} · Main`,
      configuracion: { urlWebhook: WEBHOOK, esMontoEditable: false },
      limitesDeUso: { cantidadMaximaPagosExitosos: 1 },
    })

    const view = await call('GET', `/v1/checkout/${payment.checkoutToken}`, undefined, {
      authorization: '',
    })
    expect(view.body.data).toEqual({ redirectUrl: `https://lk.wompi.sv/${idEnlace}` })

    // A declined card is not the end: the customer can try another.
    fake.pay(idEnlace, { approved: false })
    const declined = await call('POST', `${b.base}/orders/${order.id}/payments/${payment.id}/check`)
    expect(declined.body.payments[0].status).toBe('PENDING')

    fake.pay(idEnlace)
    const paid = await call('POST', `${b.base}/orders/${order.id}/payments/${payment.id}/check`)
    expect(paid.body).toMatchObject({ balanceDueMinor: 0, tipMinor: 50 })
    expect(paid.body.payments[0]).toMatchObject({ status: 'SUCCESS', reference: '270015' })
  })

  it('settles from a signed webhook, and refuses a forged one', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    fake.pay(idEnlace)

    expect((await webhook(notice(payment.id, idEnlace), null)).status).toBe(401)
    expect((await webhook(notice(payment.id, idEnlace), 'not-the-secret')).status).toBe(401)
    expect((await webhook(notice(uuidv7(), idEnlace), b.apiSecret)).body).toEqual({ ok: false })

    expect((await webhook(notice(payment.id, idEnlace), b.apiSecret)).body).toEqual({ ok: true })
    const after = (await call('GET', `${b.base}/orders/${order.id}`)).body
    expect(after.payments[0].status).toBe('SUCCESS')
    // A retried webhook changes nothing.
    expect((await webhook(notice(payment.id, idEnlace), b.apiSecret)).status).toBe(200)
  })

  it("doesn't trust the webhook's body: no approved payment at Wompi, nothing settles", async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    expect((await webhook(notice(payment.id, idEnlace), b.apiSecret)).status).toBe(200)
    expect((await call('GET', `${b.base}/orders/${order.id}`)).body.payments[0].status).toBe(
      'PENDING',
    )
    // Nor a payment of another amount.
    fake.pay(idEnlace, { monto: 0.01 })
    await webhook(notice(payment.id, idEnlace), b.apiSecret)
    expect((await call('GET', `${b.base}/orders/${order.id}`)).body.payments[0].status).toBe(
      'PENDING',
    )
  })

  it('closes the link when canceled; a payment that arrives anyway goes to review', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    const canceled = await call(
      'POST',
      `${b.base}/orders/${order.id}/payments/${payment.id}/cancel`,
    )
    expect(canceled.body.payments[0].status).toBe('CANCELED')
    expect(fake.links.get(idEnlace)?.usable).toBe(false)

    fake.pay(idEnlace)
    await webhook(notice(payment.id, idEnlace), b.apiSecret)
    await webhook(notice(payment.id, idEnlace), b.apiSecret)
    const reviews = (await call('GET', `${b.base}/review-items?status=OPEN`)).body.data
    const mine = reviews.filter((r: any) => r.subjectId === payment.id)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({
      kind: 'PAYMENT_MISMATCH',
      details: { reason: 'paid_after_cancel' },
    })
  })

  it('a paid link wins over the cancel at the register', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    fake.pay(idEnlace)
    const res = await call('POST', `${b.base}/orders/${order.id}/payments/${payment.id}/cancel`)
    expect(res.body.payments[0].status).toBe('SUCCESS')
  })

  it('expires unpaid links in the sweep and closes them at Wompi', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    const db = createDb({ url: env.HYPERDRIVE.connectionString, driver: 'pg' })
    await db.client.payment.update({
      where: { id: payment.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect(
      await sweepCheckouts(db, { payments: [adapter], encryptionKey: KEY }),
    ).toBeGreaterThanOrEqual(1)
    await db.dispose()
    expect(fake.links.get(idEnlace)?.usable).toBe(false)
    const after = (await call('GET', `${b.base}/orders/${order.id}`)).body
    expect(after.payments[0]).toMatchObject({
      status: 'CANCELED',
      failureReason: 'Not paid in time',
    })
  })

  it('lets a manager confirm by hand, recorded as an external payment and logged', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    const res = await call(
      'POST',
      `${b.base}/orders/${order.id}/payments/${payment.id}/confirm-by-hand`,
      {
        reference: 'Wompi 7f3a',
      },
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.payments.map((p: any) => [p.status, p.provider, p.reference])).toEqual([
      ['CANCELED', 'wompi', null],
      ['SUCCESS', 'external', 'Wompi 7f3a'],
    ])
    expect(res.body.balanceDueMinor).toBe(0)
    expect(fake.links.get(idEnlace)?.usable).toBe(false)
    const log = (await call('GET', `${b.base}/audit-log`)).body.data
    expect(log.map((e: any) => e.action)).toContain('payment.confirmed_by_hand')
  })

  it('records refunds, which are made in the Wompi panel', async () => {
    const b = await connected()
    const { order, payment, idEnlace } = await waitingPayment(b)
    fake.pay(idEnlace)
    await call('POST', `${b.base}/orders/${order.id}/payments/${payment.id}/check`)
    const refund = await call('POST', `${b.base}/orders/${order.id}/refunds`, {
      paymentId: payment.id,
      amountMinor: 450,
      reason: 'Wrong drink',
    })
    expect(refund.status, JSON.stringify(refund.body)).toBe(201)
    expect(refund.body.refunds).toMatchObject([{ status: 'SUCCESS', amountMinor: 450 }])
  })
})

describe('mock mode', () => {
  it('works without a Wompi account: the customer page approves', async () => {
    const mockApp = createTalaApp<Cloudflare.Env>({
      db: (e) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' }),
      auth: serviceToken({ token: SERVICE }),
      payments: [wompi({ webhookUrl: WEBHOOK, mock: true })],
      encryptionKey: KEY,
    })
    const req = async (method: string, path: string, body?: unknown) => {
      const res = await mockApp.request(
        path,
        {
          method,
          headers: { authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        env,
      )
      return { status: res.status, body: await res.json<any>() }
    }
    const b = await business()
    expect(
      (
        await req('PUT', `${b.base}/payment-modules/wompi`, {
          settings: { appId: 'x', apiSecret: 'y' },
        })
      ).body,
    ).toMatchObject({
      status: 'READY',
      label: 'Wompi (mock)',
    })
    const order = (
      await req('POST', `${b.base}/orders`, {
        storeId: b.store.id,
        lines: [{ variantId: b.item.variants[0].id }],
      })
    ).body
    const pending = (
      await req('POST', `${b.base}/orders/${order.id}/payments`, {
        method: 'CARD',
        provider: 'wompi',
        amountMinor: 450,
      })
    ).body
    const token = pending.payments[0].checkoutToken
    expect((await req('GET', `/v1/checkout/${token}`)).body.data).toEqual({ mock: true })
    const paid = await req('POST', `/v1/checkout/${token}`, { data: { approve: true } })
    expect(paid.body.status).toBe('SUCCESS')
  })
})
