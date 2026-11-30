import { defineChain } from 'viem'
import { foundry } from 'viem/chains'
import type { UsdcNetwork } from '../src/index.js'

export const RPC_PORT = 8547
export const RPC_URL = `http://127.0.0.1:${RPC_PORT}`
/** Anvil's first default account (public test key): deploys and mints the test USDC. */
export const ANVIL_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
/** The first contract that account deploys. */
export const TOKEN = '0x5FbDB2315678afecb367f032d93F642f64180aa3'

export const localNetwork: UsdcNetwork = {
  name: 'Local test chain',
  chain: defineChain({ ...foundry, rpcUrls: { default: { http: [RPC_URL] } } }),
  usdc: TOKEN,
  tokenName: 'USD Coin',
  tokenVersion: '2',
  publicRpcUrl: RPC_URL,
  explorerUrl: 'http://localhost',
}
