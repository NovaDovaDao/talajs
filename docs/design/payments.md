# Design: payment providers (stablecoins on Base, Salvadoran cards, Stripe)

Status: **draft, awaiting review** (2026-11-29). Nothing here is implemented yet. Reverses PLAN.md decision 7 ("cash-only for now") once approved.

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

## 9. Open questions

1. **Order:** USDC on Base first, then Wompi? (Recommended: you asked for stablecoins first, and USDC needs no processor account, so it can be tried right away on testnet.) Or both together, or Wompi first because most customers pay by card?
2. **Wompi:** does the café have, or want, a Wompi account? It pays out to a Banco Agrícola account.
3. **Wallet:** what will the café receive USDC into? This decides the testing: a self-custody wallet versus an exchange deposit address.
4. **Amount tags:** OK to charge e.g. 4.501234 USDC for a $4.50 order (the customer pays under $0.01 extra, shown on screen)? The alternative is per-order deposit addresses, which need a contract and a sweeper.
5. **Secrets:** OK to store each business's provider secrets in Tala, encrypted with a new `TALA_ENCRYPTION_KEY`?
6. **Refunds:** OK that USDC and Wompi refunds happen outside Tala and are recorded in it?
7. **Customer gas:** a plain USDC transfer needs a few cents of ETH on Base in the customer's wallet. Acceptable for v1, with the gas-free Commerce Payments Protocol as a later option?
8. **Release:** this changes the payment adapter interface (compatibly) and adds a migration. Ship as **0.3.0** (minor) rather than a patch?
