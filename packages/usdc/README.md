# @talajs/usdc

USDC on Base for [Tala](../../README.md). Customers pay from their own wallet by scanning a QR code at the register, with **no network fee for them**. The money goes straight to the business's own wallet.

**How a payment works:**
1. The register shows a QR code for the checkout page.
2. The customer opens it in their wallet (Coinbase Wallet, the Base app, MetaMask) and **signs** an authorization for exactly that amount to the business's wallet. That's USDC's built-in EIP-3009 `transferWithAuthorization`, and signing costs nothing.
3. The business's **operator wallet** submits the signature and pays the network fee, a fraction of a cent on Base. The USDC moves directly from the customer to the business.
4. The register sees the payment within a second or two.

**The operator wallet:**
- **Who controls it:** each business gets its own. Tala generates its key and stores it encrypted (`encryptionKey` in `createTalaApp`).
- **What it holds:** only what the business puts in it, i.e. a little ETH for network fees and some USDC for refunds. Sales never pass through it.
- **Refunds** are sent from it to the customer's wallet. If it holds too little USDC, the refund fails and says how much to add, and where.
- The owner can **withdraw** the refund float back to the business's wallet at any time.

```ts
import { createTalaApp } from '@talajs/api'
import { usdcOnBase } from '@talajs/usdc'

createTalaApp<Env>({
  db,
  auth,
  payments: (env) => [usdcOnBase({ network: 'base', rpcUrl: env.BASE_RPC_URL })],
  encryptionKey: (env) => env.TALA_ENCRYPTION_KEY,   // openssl rand -base64 32
})
```

Each business then sets it up in the admin under **Payments**: enter the wallet that receives payments, send a little ETH to the operator wallet shown there, and USDC appears at the register.

| Option | |
|---|---|
| `network` | `'base'` (default, real money) or `'base-sepolia'` (testnet). |
| `rpcUrl` | JSON-RPC endpoint. Defaults to the public one; use Alchemy, QuickNode or similar for volume. |
| `minGasEth` | Below this much ETH in the operator wallet, the module asks for funds. Default `0.00005`. |
| `expiresInMinutes` | How long a customer has to pay. Default 15. |

**Notes:**
- **Prices must be in US dollars:** 1 USDC is treated as 1 USD.
- **Customers need a wallet** that can open a web page and sign typed data. Coinbase Wallet, the Base app and MetaMask all can. The checkout page also offers "open in your wallet" links for phones that scan with the camera.
- **Keep the encryption key safe.** Without it, Tala can't use the operator wallets, and each business would have to set up again with a new one. Move funds out of the old wallet first.
- **Tests** run against a local [anvil](https://book.getfoundry.sh/anvil/) chain with a minimal EIP-3009 test token, so Foundry must be installed to run them.
