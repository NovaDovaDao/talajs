import type { PaymentMethod } from '@talajs/contracts'

/**
 * A payment processor (card, crypto, …). Cash is built in and needs no adapter.
 *
 * Two shapes, and an adapter can offer either:
 * - **`charge`**: Tala records the payment `PENDING`, calls `charge` outside any transaction,
 *   and stores the outcome. For processors that answer at once.
 * - **`checkout`**: the customer completes it (a QR code at the counter, a link online). Tala
 *   records the payment `PENDING` with a random checkout token and an expiry; the customer's
 *   checkout page shows `checkout.view` and posts to `checkout.submit`, which settles it. An
 *   unpaid checkout is canceled when it expires.
 *
 * Adapters must be idempotent on `paymentId` / `refundId`: a retried request can call them again.
 *
 * A business connects an adapter through its payment module (`setup`): public settings are
 * stored as `config`, a secret (an API key, a wallet key) is stored encrypted, and `status`
 * reports whether it can take payments.
 */
export interface PaymentAdapter {
  /** Stored as `payment.provider`, e.g. `"usdc-base"`. `"external"` is reserved. */
  readonly id: string
  /** Shown in the admin, e.g. "USDC on Base". */
  readonly label?: string
  readonly methods: readonly PaymentMethod[]
  charge?(request: ChargeRequest, account: PaymentAccountContext): Promise<ChargeResult>
  checkout?: CheckoutAdapter
  refund(request: RefundRequest, account: PaymentAccountContext): Promise<RefundResult>
  /** Connect or update the business's module. Without `setup`, the adapter needs no setup. */
  setup?(
    settings: Record<string, unknown>,
    current: PaymentAccountContext | null,
  ): Promise<SetupResult>
  /** Whether the module can take payments now, and what to show the owner. */
  status?(account: PaymentAccountContext): Promise<ModuleState>
  /** Owner actions, e.g. `withdraw`. */
  actions?: Record<
    string,
    (account: PaymentAccountContext, input: Record<string, unknown>) => Promise<unknown>
  >
}

export interface CheckoutAdapter {
  /** Minutes until an unpaid checkout is canceled. Default 15. */
  expiresInMinutes?: number
  /** Called when the payment is created; throw `PaymentUnavailableError` to refuse. */
  start?(request: ChargeRequest, account: PaymentAccountContext): Promise<void>
  /** Public data for the customer's checkout page. */
  view(payment: CheckoutPayment, account: PaymentAccountContext): Promise<unknown>
  /** The customer's submission: complete the payment and report the outcome. */
  submit(
    payment: CheckoutPayment,
    account: PaymentAccountContext,
    data: Record<string, unknown>,
  ): Promise<ChargeResult>
}

/** A business's connection to an adapter. */
export interface PaymentAccountContext {
  tenantId: string
  /** Public settings from `setup`. */
  config: Record<string, unknown>
  /** The decrypted secret from `setup`, or null. */
  secret(): Promise<string | null>
}

export interface SetupResult {
  /** Public settings, returned by the API (no secrets). */
  config: Record<string, unknown>
  /** Stored encrypted. Omit to keep the current one. */
  secret?: string
  /** The provider's id for the account, e.g. a wallet address or merchant id. */
  externalAccountId: string
}

export interface ModuleState {
  status: 'READY' | 'NEEDS_FUNDS' | 'NOT_SET_UP'
  /** What the owner should do, e.g. "Send ETH on Base to 0x… for gas". */
  message?: string
  /** Shown in the admin: addresses, balances. Never secrets. */
  details?: Record<string, unknown>
}

/** Thrown by an adapter when it can't take a payment now (not set up, out of gas, …). */
export class PaymentUnavailableError extends Error {
  override name = 'PaymentUnavailableError'
}

export interface ChargeRequest {
  tenantId: string
  storeId: string
  orderId: string
  paymentId: string
  method: PaymentMethod
  amountMinor: number
  tipMinor: number
  currency: string
}

export interface ChargeResult {
  status: 'SUCCESS' | 'FAILED'
  /** The processor's id for the payment (a transaction hash, a charge id). */
  externalId?: string
  failureReason?: string
  /** Crypto asset, e.g. `"USDC"`. */
  asset?: string
  /** Who paid, e.g. a wallet address: refunds go back there. */
  payer?: string
}

export interface CheckoutPayment {
  id: string
  tenantId: string
  orderId: string
  amountMinor: number
  tipMinor: number
  currency: string
  expiresAt: Date | null
}

export interface RefundRequest {
  tenantId: string
  paymentId: string
  refundId: string
  /** The processor's payment id from `ChargeResult.externalId`. */
  externalId: string | null
  /** From `ChargeResult.payer`. */
  payer: string | null
  amountMinor: number
  currency: string
}

export interface RefundResult {
  status: 'SUCCESS' | 'FAILED'
  externalId?: string
  /** Shown to the merchant, e.g. "Not enough USDC in the refund wallet: send 3.30 USDC to 0x…". */
  failureReason?: string
}
