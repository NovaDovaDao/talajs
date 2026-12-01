# Design: payment providers (stablecoins on Base, Salvadoran cards, Stripe)

Status: **approved and implemented** (2026-11-30): answers in §9 and §12, with §10 as amended by §12. Results and remaining steps are in PLAN.md ("Payments results", §8). Nothing here is implemented yet. Reverses PLAN.md decision 7 ("cash-only for now") once approved.

## 1. Goal

Let a business take payments other than cash at the counter and online. The first consumer is a café in El Salvador, so the options that matter are the ones a Salvadoran business can actually use. Tala stays generic: providers are adapters, and each business connects its own accounts.

## 2. What the research found (2026-11-29)

| Option | Usable by a Salvadoran café? | Notes |
|---|---|---|
| **Stripe** (cards, Terminal, stablecoins) | **No.** El Salvador isn't a supported country. Terminal and stablecoin acceptance exclude it too. | The only route is a US company (Atlas), unverified. Still worth an adapter later, for businesses in supported countries. Call the REST API with `fetch`; stripe-node doesn't document Workers support. |
| **Wompi El Salvador** (Banco Agrícola) | **Yes.** | OAuth client credentials per business; test mode; status lookup; webhooks signed with HMAC-SHA256 of the raw body. Hosted payment links and QR Quick-Pay keep card data off Tala (no PCI scope). 3.5% per sale, no monthly fee, daily payout to a Banco Agrícola account, USD. **Gaps:** no refund/void API, no idempotency, no platform onboarding (each business opens its own account). Card-present MPOS needs Wompi-registered devices sending EMV data: a native-app job, not the web register. |
| Pagadito | Probably | Links/QR/MPOS, 5% + $0.25, payout within 15 days; API docs unreachable. Not first. |
| n1co | Unknown | Good hardware, no public API docs. |
| Banco Cuscatlán ePay | No (unchanged) | Bank host-to-host, raw card data. |
| **USDC on Base, direct** | **Yes.** Acceptance is voluntary since 2025; books stay in USD. | No processor, no fees beyond gas (fractions of a cent). EIP-681 QR codes; blocks every 200 ms; reorg risk negligible after L2 inclusion, ~2 min to L1 batch. The merchant's own wallet receives; the platform holds no keys or funds. **Catch:** a plain transfer needs a little ETH for gas in the customer's wallet (unless their wallet sponsors it, unverified); transfers carry no memo, so matching needs a per-order amount tag. |
| USDC via Base's Commerce Payments Protocol | Yes, later | Audited escrow contracts with authorize/capture/refund; the customer signs (EIP-3009), so they need no ETH. But the platform runs an **operator hot wallet** that pays gas and funds refunds: custody-adjacent, more to secure. A v2 option. |
| Coinbase Commerce / Coinbase merchant products | Unverified | Docs unreachable; status and El Salvador eligibility unknown. |
| x402 | Not for the counter | An HTTP paywall for APIs; maybe for online ordering later. |

**Recommendation:** USDC on Base (direct) first, then Wompi, behind a shared asynchronous payment core. Stripe and the Commerce Payments Protocol later.

## 3. The core: asynchronous payments

Today an adapter's `charge` must return the final result. QR codes, payment links and on-chain transfers all settle *later*, so the core changes first, without breaking existing adapters.

- **Adapters can start a payment** instead of finishing it: `start(request) → { status: 'PENDING', externalId, action }`, where `action` is what the register shows:
  - `qr`: a payload and a caption, e.g. the EIP-681 URI or Wompi's QR link;
  - `redirect`: a URL, for online checkout or a customer's phone;
  - plus an expiry.

  Synchronous adapters keep implementing `charge`.
- **The payment stays `PENDING`**, which already reserves its amount against the order's balance, until one of these confirms it:
  - **a webhook:** `POST <tala>/v1/payments/webhooks/{provider}`. The adapter verifies the signature, the raw event is stored once in `ProviderEvent` (deduplicated), then the adapter resolves it to a payment and an outcome.
  - **a check on demand:** the register polls the payment; if it's still pending, Tala asks the adapter (`check(externalId)`). That's how on-chain payments are seen within a second without a long-running watcher. A cron sweep also catches anything nobody is watching.
- **Settling** is one place, whatever triggered it: conditional on still being `PENDING`, so a webhook and a poll racing settle it once. It then emits `payment.succeeded` or `payment.failed` as today.
- **Expiry:** an unpaid `PENDING` payment is canceled after its window (default 15 minutes), which releases the order's balance. A late payment after cancellation becomes a review item, not lost money.
- **Refunds:** adapters that can refund do. Where the provider can't (Wompi) or the money left a wallet Tala doesn't control (USDC), the refund is made outside Tala and recorded in it ("refunded via Wompi panel", "sent from the café's wallet, tx 0x…"), so the books stay right.
- **Offline registers:** unchanged. Only cash can be recorded offline.

## 4. Per-business setup

- `PaymentAccount` (exists) holds one row per business per provider, with its status. It gains:
  - `config`: public settings, such as the receiving wallet address;
  - `credentials`: secrets such as Wompi's client secret, **encrypted** with AES-GCM under a new deployment secret, `TALA_ENCRYPTION_KEY`. Never returned by the API, never logged.
- Owners connect providers in the admin (**Settings → Payments**), with a test step ("create a $0.01 test payment link", "show a test QR") before it's live.
- The register's Charge dialog offers the enabled methods: Cash, Card (Wompi), USDC (Base).

## 5. USDC on Base (first provider)

- **Setup:** the owner enters the business's Base address. It can be self-custody (Coinbase Wallet, the Base app, MetaMask) or an exchange deposit address; that's their choice, and Tala holds no keys.
- **Charging:**
  - The register shows a QR with an EIP-681 URI: `ethereum:<USDC contract>@8453/transfer?address=<business>&uint256=<amount>`.
  - **Matching:** USDC has 6 decimals and transfers carry no memo. So each pending payment gets a unique tag in the last 4 decimals: 4.50 USD becomes 4.501234 USDC, a tag worth under $0.01. A payment matches the open pending payment with that exact amount to that address. The tag is shown on screen.
- **Seeing it:** `check` reads recent USDC `Transfer` logs to the address over JSON-RPC (`eth_getLogs`). The register polls every second while the QR is up, and a cron sweep covers anything nobody is watching.
  - Accept after the transaction is in a block (~200 ms); amounts are small and reorgs after inclusion are practically unheard of.
  - Record the transaction hash, the sender and the block. The same transfer can never settle two payments: a unique index on the transaction hash plus log index.
- **RPC:** a deployment setting (`BASE_RPC_URL`). Base's public endpoint for small volumes, or a provider such as Alchemy or QuickNode.
- **Wrong amounts:**
  - An underpayment, overpayment or late payment to the address that matches nothing goes to the review queue, with the transaction, so a person can sort it out.
  - Refunds are sent by the business from its wallet and recorded in Tala.
- **Testnet:** Base Sepolia with test USDC for development and the café's first trial.

## 6. Wompi (second provider)

- **Setup:** the owner pastes the App ID and API Secret from their Wompi panel. Tala stores the secret encrypted (§4) and gets an OAuth token per request (cached briefly).
- **Charging:** a payment link per payment. The response carries the hosted page's URL and QR. It's shown on the register (the customer pays on their phone) or opened for online orders. `idExterno` = the payment id, so the outcome can be matched to the payment.
- **Seeing it:**
  - the webhook, with its `wompi_hash` HMAC verified, then confirmed with `GET /TransaccionCompra/{id}` as Wompi suggests;
  - plus `check` on demand, the same way.
- **Refunds:** made in Wompi's panel and recorded in Tala (no API).
- **Later:** card-present with MPOS or Tap-on-Phone, which needs a native register app.

## 7. What stays out

- Stripe: an adapter for businesses in supported countries, when someone needs it.
- The Commerce Payments Protocol (gas-free USDC with escrow): needs an operator hot wallet, so it gets its own design.
- Pagadito and n1co: until their APIs can be verified.
- Card data in Tala: never. Hosted pages, QR codes and devices only.

## 8. Plan of work (after your OK)

1. **Core:**
   - async adapter interface, `check`, webhooks endpoint, settlement, expiry sweep, late-payment review items, recorded external refunds;
   - `PaymentAccount` config and encrypted credentials;
   - migration `0005`;
   - tests with a fake async adapter.
2. **USDC on Base:**
   - adapter, amount tags, RPC log checks, sweep;
   - tests against a stubbed RPC, then a manual run on Base Sepolia.
3. **Admin:** Settings → Payments (connect, test, disable), Charge dialog with "waiting for payment" and the QR, review items for unmatched transfers.
4. **Wompi:** adapter, webhook, the test mode run.
5. Docs (adapters guide, PLAN decision 12), changeset.

## 9. Answers (2026-11-29) and what they change

1. **USDC on Base first.** Wompi later.
2. **Wompi:** later.
3. **The café's own wallet** receives payments. Development and tests use a generated dummy wallet on Base Sepolia.
4. Amount tags: yes. **Superseded:** gas-free payments (below) match by nonce, so no tags are needed.
5. Secrets: more information requested; see §10.
6. **Refunds happen inside Tala.**
7. **Customers must not need ETH.** The business pays the gas ("I will add ETH for gas").
8. **Release as 0.3.0.**

## 10. Revised USDC design: gas-free for the customer (replaces §5's plain transfer)

- **Pay:**
  - The register shows a QR code for a Tala checkout page, `https://<host>/pay/<paymentId>`.
  - The customer opens it in their wallet (Coinbase Wallet, the Base app, MetaMask) and signs an EIP-712 `TransferWithAuthorization` for exactly the amount, to the business's own wallet, valid for the payment's window.
  - The nonce is derived from the payment id, which makes matching exact and each authorization single use.
  - The customer pays nothing beyond the price.
- **Submit:** Tala's **operator wallet** calls `transferWithAuthorization` on Circle's USDC contract and pays the gas. Funds go straight from the customer to the business. The operator never holds them.
- **Confirm:** the transaction receipt, then the `AuthorizationUsed` and `Transfer` logs, then settle once.
- **Refunds, inside Tala:**
  - **Default:** the owner presses Refund in the admin, connects their wallet in the browser, and sends the USDC to the payer's address (known from the authorization). Tala records the transaction and confirms it on-chain.
  - **Optional:** automatic refunds from a USDC float in the operator wallet.
- **Operator wallet secrets:**
  - One operator wallet per business.
  - Its private key is generated by Tala and stored AES-GCM-encrypted under a `TALA_ENCRYPTION_KEY` Worker secret. Only gas (ETH) sits in it; sales never pass through it.
  - The admin shows its address and balance, warns when gas runs low, and can rotate it.
- **Why not Base's Commerce Payments Protocol:** escrow, authorize and capture aren't needed for counter sales. Plain EIP-3009 uses only Circle's audited USDC contract and sends funds straight to the business.

## 11. Open questions (round 2)

1. **Operator wallet:** one per business, with its key encrypted in the database (recommended), or one per deployment as a Worker secret?
2. **Refunds:** signed by the owner in the admin (recommended), or automatic from a USDC float in the operator wallet, or both?

## 12. Decisions, round 2 (2026-11-29)

1. **Operator wallet:** one per business. Its key is generated by Tala and stored encrypted in the database (AES-GCM under `TALA_ENCRYPTION_KEY`).
2. **Refunds: automatic, from a small USDC float in the operator wallet.** The float is the business's money, in the business's operator wallet. Tala-the-software holds the key to act for the business, never funds of its own. No USDC, no refund.
   - A refund that exceeds the float fails with a clear message naming the shortfall and the address to fund. For example: "Not enough USDC in the refund wallet (has 1.20, needs 4.50). Send USDC on Base to 0x… and try again."
   - The refund is recorded as failed, so it can be retried.
3. **The payments module shows its status** in the admin:
   - **Not set up**, **Ready** or **Needs funds**;
   - the receiving address;
   - the operator address, its ETH (gas) and USDC (refund float) balances;
   - warnings when gas is low.

   USDC is offered as a payment method at the register only when the module is set up and has gas. Owner-signed refunds (§10) are dropped.
