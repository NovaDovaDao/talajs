# Payments

Cash is built in. Other methods come from **payment modules**: adapters you add to `createTalaApp({ payments })`, which each business then connects in the admin under **Payments**. The first module is [`@talajs/usdc`](../packages/usdc): USDC on Base, gas-free for customers. Design and the provider research behind it: [`docs/design/payments.md`](design/payments.md).

## For the deployment

1. Add the module and an encryption key:
   ```ts
   createTalaApp<Env>({
     …,
     payments: (env) => [usdcOnBase({ network: 'base', rpcUrl: env.BASE_RPC_URL })],
     encryptionKey: (env) => env.TALA_ENCRYPTION_KEY,
   })
   ```
   `wrangler secret put TALA_ENCRYPTION_KEY` with `openssl rand -base64 32`. Keep a copy somewhere safe.
2. In the Cron Trigger, cancel checkouts nobody paid: `sweepCheckouts(db)` from `@talajs/api`. They're also canceled when someone looks at them, and they expire on-chain anyway.
3. Run `tala-db migrate`: migration `0005` adds payment modules and checkouts.
4. Serve the admin. The customer's checkout page is `<admin>/pay/<token>`, so it must be reachable without signing in. Don't put Cloudflare Access in front of it.

`examples/worker` does all of this, on Base Sepolia by default (`USDC_NETWORK`).

## For a business (in the admin)

**Payments → USDC on Base:**
1. Enter **your wallet**, the one that receives payments. Tala never holds its keys.
2. Tala creates the **operator wallet** and shows its address. Send it a little **ETH on Base** for network fees: a few dollars' worth covers thousands of payments. The status turns **Ready**.
3. Optionally send it some **USDC** for refunds.

The page shows both balances, warns when ETH for fees runs low, and can withdraw the refund USDC back to your wallet.

## At the register

**Charge**, then **USDC**, then **Show QR code**:
1. The customer scans it with their wallet app, checks the amount and approves.
2. The register shows **Paid** and completes the order.
3. A payment not made within 15 minutes is canceled, and so is one you cancel. Either way the balance is free again.

## Refunds

Refunds go from the operator wallet back to the wallet that paid. If it doesn't hold enough USDC, the refund fails with a message naming the shortfall and the address to fund. It's recorded as failed, so you can try again once funded.

## Writing a payment module

See [adapters.md](adapters.md#payments-paymentadapter): synchronous `charge`, or a customer-completed `checkout` with `view` and `submit`, plus `setup`, `status`, `actions` and `refund`.
