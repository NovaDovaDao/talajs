import { env } from 'cloudflare:workers'
import { createTalaApp } from '@talajs/api'
import { serviceToken } from '@talajs/api/auth/service-token'
import { uuidv7 } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { createPublicClient, createWalletClient, type Hex, http, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { usdcOnBase } from '../src/index.js'
import { ANVIL_KEY, localNetwork, RPC_URL, TOKEN } from './chain.js'

const SERVICE = 'test-service-token-0123456789abcdef0123456789'
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const app = createTalaApp<Cloudflare.Env>({
  db: (e) => createDb({ url: e.HYPERDRIVE.connectionString, driver: 'pg' }),
  auth: serviceToken({ token: SERVICE }),
  payments: [usdcOnBase({ network: localNetwork, rpcUrl: RPC_URL })],
  encryptionKey: KEY,
})

const chain = localNetwork.chain
const pub = createPublicClient({ chain, transport: http(RPC_URL) })
const minter = createWalletClient({
  account: privateKeyToAccount(ANVIL_KEY),
  chain,
  transport: http(RPC_URL),
})
const token = parseAbi([
  'function mint(address to, uint256 value)',
  'function balanceOf(address) view returns (uint256)',
])
const usdc = (address: Hex) =>
  pub.readContract({ address: TOKEN, abi: token, functionName: 'balanceOf', args: [address] })
async function mint(to: Hex, units: bigint) {
  const hash = await minter.writeContract({
    address: TOKEN,
    abi: token,
    functionName: 'mint',
    args: [to, units],
  })
  await pub.waitForTransactionReceipt({ hash })
}
const rpc = (method: string, params: unknown[]) =>
  fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })

async function call(method: string, path: string, body?: unknown, auth = true) {
  const headers: Record<string, string> = {}
  if (auth) headers.authorization = `Bearer ${SERVICE}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(
    path,
    { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    env,
  )
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

/** A business with a store and a $4.50 item, and its USDC module connected to a fresh wallet. */
async function business() {
  const t = await call('POST', '/v1/tenants', {
    name: 'Chain Café',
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
  const cafe = privateKeyToAccount(generatePrivateKey()).address
  const order = async () =>
    (
      await call('POST', `${base}/orders`, {
        storeId: store.id,
        lines: [{ variantId: item.variants[0].id, quantity: 1 }],
      })
    ).body
  return { base, cafe, order }
}

/** What a customer's wallet does with the checkout page's data: sign the typed data. */
async function sign(customer: ReturnType<typeof privateKeyToAccount>, data: any) {
  const td = data.typedData
  const message = {
    from: customer.address,
    ...td.message,
    value: BigInt(td.message.value),
    validAfter: BigInt(td.message.validAfter),
    validBefore: BigInt(td.message.validBefore),
  }
  return customer.signTypedData({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message,
  })
}

describe('USDC on Base', () => {
  it('needs a receiving wallet and gas before it takes payments', async () => {
    const { base, cafe, order } = await business()
    expect((await call('GET', `${base}/payment-modules`)).body.data[0]).toMatchObject({
      provider: 'usdc-base',
      status: 'NOT_SET_UP',
    })
    expect(
      (
        await call('PUT', `${base}/payment-modules/usdc-base`, {
          settings: { receivingAddress: 'nope' },
        })
      ).status,
    ).toBe(400)

    const setup = await call('PUT', `${base}/payment-modules/usdc-base`, {
      settings: { receivingAddress: cafe },
    })
    expect(setup.body).toMatchObject({
      status: 'NEEDS_FUNDS',
      available: false,
      details: { receivingAddress: cafe, gasEth: '0' },
    })
    expect(setup.body.message).toMatch(/Send a little ETH/)
    const operator = setup.body.details.operatorAddress
    expect(operator).toMatch(/^0x[0-9a-fA-F]{40}$/)
    const o = await order()
    const refused = await call('POST', `${base}/orders/${o.id}/payments`, {
      method: 'CRYPTO',
      amountMinor: o.totalMinor,
    })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'payment_unavailable'])

    await rpc('anvil_setBalance', [operator, toHex(10n ** 16n)])
    const ready = (await call('GET', `${base}/payment-modules`)).body.data[0]
    expect(ready).toMatchObject({
      status: 'READY',
      available: true,
      details: { gasEth: '0.01', refundFloatUsdc: '0' },
    })
    expect(ready.message).toMatch(/Refunds need USDC/)
    // Changing the receiving wallet keeps the operator wallet.
    const other = privateKeyToAccount(generatePrivateKey()).address
    const updated = await call('PUT', `${base}/payment-modules/usdc-base`, {
      settings: { receivingAddress: other },
    })
    expect(updated.body.details.operatorAddress).toBe(operator)
  })

  it('takes a gas-free payment, refunds from the float, and withdraws the float', async () => {
    const { base, cafe, order } = await business()
    const setup = await call('PUT', `${base}/payment-modules/usdc-base`, {
      settings: { receivingAddress: cafe },
    })
    const operator = setup.body.details.operatorAddress as Hex
    await rpc('anvil_setBalance', [operator, toHex(10n ** 16n)])

    const customer = privateKeyToAccount(generatePrivateKey()) // holds USDC, no ETH
    await mint(customer.address, 20_000_000n)
    const o = await order()
    const created = await call('POST', `${base}/orders/${o.id}/payments`, {
      method: 'CRYPTO',
      amountMinor: o.totalMinor,
      tipMinor: 50,
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const payment = created.body.payments[0]
    expect(payment.status).toBe('PENDING')

    const view = await call('GET', `/v1/checkout/${payment.checkoutToken}`, undefined, false)
    expect(view.body).toMatchObject({
      businessName: 'Chain Café',
      status: 'PENDING',
      totalMinor: o.totalMinor + 50,
      data: { amount: '5', payTo: cafe },
    })

    // A signature for a different amount is refused.
    const wrong = await sign(customer, {
      typedData: {
        ...view.body.data.typedData,
        message: { ...view.body.data.typedData.message, value: '1' },
      },
    })
    const bad = await call(
      'POST',
      `/v1/checkout/${payment.checkoutToken}`,
      { data: { from: customer.address, signature: wrong } },
      false,
    )
    expect([bad.status, bad.body.error.message]).toEqual([
      400,
      'The signature does not match this payment',
    ])

    const signature = await sign(customer, view.body.data)
    const paid = await call(
      'POST',
      `/v1/checkout/${payment.checkoutToken}`,
      { data: { from: customer.address, signature } },
      false,
    )
    expect(paid.body.status, JSON.stringify(paid.body)).toBe('SUCCESS')
    expect(await usdc(cafe)).toBe(5_000_000n)
    expect(await pub.getBalance({ address: customer.address })).toBe(0n) // the customer paid no gas
    const after = (await call('GET', `${base}/orders/${o.id}`)).body.payments[0]
    expect(after).toMatchObject({ status: 'SUCCESS', payer: customer.address, asset: 'USDC' })
    expect(after.externalId).toMatch(/^0x[0-9a-f]{64}$/)

    // Refund: the float is empty, so it says what to do.
    const short = await call('POST', `${base}/orders/${o.id}/refunds`, {
      paymentId: payment.id,
      amountMinor: 100,
      reason: 'Spilled',
    })
    const failed = short.body.refunds.at(-1)
    expect(failed.status).toBe('FAILED')
    expect(failed.failureReason).toBe(
      `Not enough USDC in the refund wallet (has 0, needs 1). Send USDC on Local test chain to ${operator} and try again.`,
    )
    await mint(operator, 3_000_000n)
    const refunded = await call('POST', `${base}/orders/${o.id}/refunds`, {
      paymentId: payment.id,
      amountMinor: 100,
      reason: 'Spilled',
    })
    expect(refunded.body.refunds.at(-1).status).toBe('SUCCESS')
    expect(await usdc(customer.address)).toBe(20_000_000n - 5_000_000n + 1_000_000n)

    const withdrawn = await call('POST', `${base}/payment-modules/usdc-base/actions/withdraw`, {
      input: {},
    })
    expect(withdrawn.body.result).toMatchObject({ sent: '2', to: cafe })
    expect(await usdc(cafe)).toBe(7_000_000n)
    expect(withdrawn.body.module.details.refundFloatUsdc).toBe('0')
  })

  it('tells the customer when their wallet is short', async () => {
    const { base, cafe, order } = await business()
    const setup = await call('PUT', `${base}/payment-modules/usdc-base`, {
      settings: { receivingAddress: cafe },
    })
    await rpc('anvil_setBalance', [setup.body.details.operatorAddress, toHex(10n ** 16n)])
    const customer = privateKeyToAccount(generatePrivateKey())
    await mint(customer.address, 1_000_000n)
    const o = await order()
    const p = (
      await call('POST', `${base}/orders/${o.id}/payments`, {
        method: 'CRYPTO',
        amountMinor: o.totalMinor,
      })
    ).body.payments[0]
    const view = await call('GET', `/v1/checkout/${p.checkoutToken}`, undefined, false)
    const res = await call(
      'POST',
      `/v1/checkout/${p.checkoutToken}`,
      { data: { from: customer.address, signature: await sign(customer, view.body.data) } },
      false,
    )
    expect([res.status, res.body.error.code]).toEqual([402, 'insufficient_funds'])
    expect(res.body.error.message).toMatch(
      /Not enough USDC in your wallet .* \(has 1, needs 4\.5\)/,
    )
    // Still payable after topping up.
    await mint(customer.address, 10_000_000n)
    const ok = await call(
      'POST',
      `/v1/checkout/${p.checkoutToken}`,
      { data: { from: customer.address, signature: await sign(customer, view.body.data) } },
      false,
    )
    expect(ok.body.status).toBe('SUCCESS')
  })
})
