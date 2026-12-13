# Payments

Cash is built in. Other methods come from **payment modules**: adapters you add to `createTalaApp({ payments })`, which each business then connects in the admin under **Payments**. The modules so far are [`@talajs/usdc`](../packages/usdc) (USDC on Base, gas-free for customers) and [`@talajs/wompi`](../packages/wompi) (card payments on a Wompi payment link, El Salvador). Money taken outside Tala needs no module: see **Payment types** below. Design and the provider research behind it: [`docs/design/payments.md`](design/payments.md).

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
4. Serve the customer's checkout page with `serveCheckout` from `@talajs/admin`. Payment QR codes and links open it at `/pay/<token>`, so it must be reachable without signing in: don't put Cloudflare Access in front of it.
   ```ts
   const checkout = serveCheckout<Env>({ assets: (env) => env.ADMIN, apiBase: '/tala' })
   app.get('/pay/*', (c) => checkout(c.req.raw, c.env))
   ```
   With the admin mounted at `/`, add this route before the admin's. To put the page somewhere else, set `checkout: { url }` in `createTalaApp` (a path like `/checkout`, or a full URL) and the same `basePath` in `serveCheckout`. Each payment's `checkoutUrl` is the whole link.

`examples/worker` does all of this, on Base Sepolia by default (`USDC_NETWORK`).

## Payment types (no module needed)

The ways a business takes money **outside Tala**: its own card terminal, a bank transfer, a voucher. Each business lists them under **Payments → At the register**; every business starts with **Card**.
- At the register, after **Cash**, each type is a button. The cashier charges it outside Tala, then records it, optionally with a reference (an approval code, a transfer number). A type can require the reference.
- Payments show the type's name on the order, the receipt and the **sales by payment method** report, where each type, each payment module and cash is its own line.
- Rename or archive a type any time; past payments follow the new name. Only owners change them.
- API: `GET/POST/PATCH/DELETE /payment-types`, and `paymentTypeId` (plus `reference`) on `POST /orders/{id}/payments`. Every payment has a `label` for showing it.

## For a business (in the admin)

**Payments → USDC on Base:**
1. Enter **your wallet**, the one that receives payments. Tala never holds its keys.
2. Tala creates the **operator wallet** and shows its address. Send it a little **ETH on Base** for network fees: a few dollars' worth covers thousands of payments. The status turns **Ready**.
3. Optionally send it some **USDC** for refunds.

The page shows both balances, warns when ETH for fees runs low, and can withdraw the refund USDC back to your wallet.

**Payments → Wompi:** enter the **App ID** and **API Secret** from the Wompi panel. The card shows the business's name at Wompi, and whether it's still in test mode.

## At the register

**Charge**, then **USDC**, then **Show QR code**:
1. The customer scans it with their wallet app, checks the amount and approves.
2. The register shows **Paid** and completes the order.
3. A payment not made within 15 minutes is canceled, and so is one you cancel. Either way the balance is free again.

**Wompi** works the same way: the QR code opens Wompi's payment page, where the customer pays by card. Managers can **confirm by hand** a payment they can see in the Wompi panel when its confirmation doesn't arrive.

**Card**, or any other payment type: charge it on your terminal (or take the transfer), then **Approved on the terminal** (or **Record**), with a reference when it's needed.

## Refunds

- **Cash, payment types, Wompi:** make the refund there (the drawer, the terminal, the Wompi panel), then record it in Tala. Wompi has no refund API.
- **USDC:** refunds go from the operator wallet back to the wallet that paid. If it doesn't hold enough USDC, the refund fails with a message naming the shortfall and the address to fund. It's recorded as failed, so you can try again once funded.

## Writing a payment module

See [adapters.md](adapters.md#payments-paymentadapter): synchronous `charge`, or a customer-completed `checkout`. A checkout settles through `submit` (the customer's page posts to Tala, as USDC does) or, for pages the provider hosts, through `check` (Tala asks the provider when the register polls, when a `webhook` arrives at `POST /v1/webhooks/{id}`, and before expiring it), with `cancel` closing it at the provider. Plus `setup`, `status`, `actions`, and an optional `refund` (without it, refunds are made in the provider's dashboard and recorded in Tala).
