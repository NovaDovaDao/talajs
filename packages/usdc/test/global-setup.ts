// Runs in Node before the workerd pool: a fresh Tala schema, and a local chain with a test USDC.
import { type ChildProcess, spawn } from 'node:child_process'
import { migrate } from '@talajs/db/migrate'
import pg from 'pg'
import { createWalletClient, http, publicActions } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { foundry } from 'viem/chains'
import { ANVIL_KEY, RPC_PORT, TOKEN } from './chain.js'
import { testUsdcAbi, testUsdcBytecode } from './contracts/test-usdc.js'

let anvil: ChildProcess | undefined

export default async function setup() {
  const url = process.env.TALA_TEST_DATABASE_URL ?? 'postgresql://localhost:5432/tala_test'
  if (!/test/i.test(new URL(url).pathname)) throw new Error(`Refusing to reset ${url}`)
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  await client.query('DROP SCHEMA IF EXISTS tala, tala_auth CASCADE')
  await client.query(
    "DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database()); END $$",
  )
  await client.end()
  await migrate({ url })

  // A plain local chain (no fork, no network): `anvil` from Foundry must be on PATH.
  anvil = spawn('anvil', ['--port', String(RPC_PORT), '--silent'], { stdio: 'ignore' })
  const wallet = createWalletClient({
    account: privateKeyToAccount(ANVIL_KEY),
    chain: foundry,
    transport: http(`http://127.0.0.1:${RPC_PORT}`),
  }).extend(publicActions)
  for (let i = 0; i < 50; i++) {
    try {
      await wallet.getChainId()
      break
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const hash = await wallet.deployContract({ abi: testUsdcAbi, bytecode: testUsdcBytecode })
  const receipt = await wallet.waitForTransactionReceipt({ hash })
  if (receipt.contractAddress?.toLowerCase() !== TOKEN.toLowerCase()) {
    throw new Error(`Test USDC deployed at ${receipt.contractAddress}, expected ${TOKEN}`)
  }
  return () => {
    anvil?.kill()
  }
}
