import type { Address, Chain } from 'viem'
import { base, baseSepolia } from 'viem/chains'

export interface UsdcNetwork {
  /** Shown to people, e.g. "Base". */
  name: string
  chain: Chain
  /** The USDC contract. */
  usdc: Address
  /** USDC's EIP-712 domain: Circle uses "USD Coin" on Base and "USDC" on Base Sepolia. */
  tokenName: string
  tokenVersion: string
  /** Public RPC for customers' wallets (adding the network), and a block explorer. */
  publicRpcUrl: string
  explorerUrl: string
}

export const NETWORKS: { base: UsdcNetwork; 'base-sepolia': UsdcNetwork } = {
  base: {
    name: 'Base',
    chain: base,
    usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    tokenName: 'USD Coin',
    tokenVersion: '2',
    publicRpcUrl: 'https://mainnet.base.org',
    explorerUrl: 'https://basescan.org',
  },
  'base-sepolia': {
    name: 'Base Sepolia (testnet)',
    chain: baseSepolia,
    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    tokenName: 'USDC',
    tokenVersion: '2',
    publicRpcUrl: 'https://sepolia.base.org',
    explorerUrl: 'https://sepolia.basescan.org',
  },
}
