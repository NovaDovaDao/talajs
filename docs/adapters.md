# Adapters

Tala keeps its edges pluggable. Each adapter is a small interface you pass to `createTalaApp` or `createTalaConsumer`; everything here is exported from `@talajs/api`.

## Auth: `AuthAdapter`

```ts
interface AuthAdapter<E> {
  readonly name: string
  /** An identity, or null if this adapter doesn't recognise the request. */
  authenticate(c: TalaContext<E>): Promise<Identity | null>
}
```

Adapters are tried in order; the first that returns an identity wins, and none means 401. An identity is `{ kind: 'staff', subject }` (looked up in `membership` by `subject`) or `{ kind: 'service', subject }` (platform automation: can create tenants and acts as owner everywhere). Registers authenticate with their own `tala_t_…` tokens, which Tala checks before your adapters.

Staff identities may also carry `email`, `emailVerified` and `name`. Set them when your source provides them:
- accepting an invitation requires `emailVerified` and an `email` matching the invitation;
- self-serve business creation requires a verified email;
- the team list and registers show `name` and `email` instead of the subject.

Built in:

| Import | Use |
|---|---|
| `@talajs/auth` (`auth.adapter`) | Built-in sign-in (Better Auth) for merchants and staff. The subject is `ba:<user id>`. See [`packages/auth`](../packages/auth). |
| `@talajs/api/auth/cloudflare-access` | Staff behind Cloudflare Access. The subject is the user's email (verified); Access service tokens become `service-token:<client id>`. |
| `@talajs/api/auth/oidc` | Bearer access tokens from any OIDC provider (JWKS discovery via `jose`). The subject is `sub`; `email`, `email_verified` and `name` claims are passed on. |
| `@talajs/api/auth/service-token` | A shared secret (≥ 32 characters) for automation and provisioning. |

Writing your own: return `null` for requests that aren't yours (so the next adapter can try), throw only for malformed credentials you're sure are yours, and return a stable `subject`: it's what memberships are keyed on and what ledgers record.

## Payments: `PaymentAdapter`

```ts
interface PaymentAdapter {
  readonly id: string                          // stored as payment.provider
  readonly label?: string                      // shown in the admin
  readonly checkoutHint?: string               // shown under the register's QR code
  readonly methods: readonly PaymentMethod[]   // 'CARD' | 'CRYPTO'
  charge?(request, account): Promise<ChargeResult>       // settles at once
  checkout?: {                                           // the customer completes it
    expiresInMinutes?: number
    start?(request, account): Promise<void | { externalId?: string }> // may throw PaymentUnavailableError
    view(payment, account): Promise<unknown>              // public data for the checkout page
    submit?(payment, account, data): Promise<ChargeResult> // the customer's submission to Tala
    check?(payment, account): Promise<ChargeResult | null> // ask the provider (hosted pages)
    cancel?(payment, account): Promise<void>              // close it at the provider
  }
  webhook?: {                                            // POST /v1/webhooks/{id}
    paymentId(body, headers): string | null
    verify(body, headers, account): Promise<boolean>     // the provider's signature
  }
  refund?(request, account): Promise<RefundResult>        // without it: refunded at the provider, recorded in Tala
  setup?(settings, current): Promise<SetupResult>         // per business: config + secret
  status?(account): Promise<ModuleState>                  // READY | NEEDS_FUNDS | NOT_SET_UP
  actions?: Record<string, (account, input) => Promise<unknown>>
}
```

Cash is built in. Every call gets the business's `account`:
- `config`: public settings from `setup`;
- `secret()`: the secret from `setup`, which Tala stores AES-GCM-encrypted under `encryptionKey`.

**With `charge`:** Tala records the payment `PENDING`, which reserves its amount against the balance, then calls `charge` **outside** any database transaction and stores the outcome. A thrown error becomes a `FAILED` payment.

**With `checkout`:**
- The payment stays `PENDING` with a random checkout token and an expiry. Its `checkoutUrl` is the customer's checkout page (`/pay/<token>` by default, see `checkout.url`), which the register shows as a QR code.
- The public `GET /v1/checkout/{token}` returns `view`; `POST` calls `submit`. A `view` of `{ redirectUrl }` sends the customer to a page the provider hosts.
- For hosted pages, `check` settles it: the register polls `POST …/payments/{id}/check`; a `webhook` (signature verified with the business's account) prompts a check too. Its body is never trusted for the outcome.
- Settling only changes a payment that's still `PENDING`, so it happens exactly once. A provider reporting a payment Tala already canceled opens a review item.
- Unpaid checkouts are canceled at expiry, and at the provider with `cancel`, after a last `check`. Cancel them from a cron with `sweepCheckouts(db, { payments, encryptionKey })`.

**Rules for implementers:**
- **Be idempotent on `paymentId` / `refundId`.** Pass them to the processor as idempotency keys: a retried request can call you again.
- **Never take raw card data.** Use hosted pages, QR codes or devices.
- **Say what to do.** A `status` message or a refund `failureReason` is shown to the merchant as is.
- **`status` answers what's true, and throws when it can't tell.** Return `NOT_SET_UP` or `NEEDS_FUNDS` only when that's so: it closes online ordering through the module. A network error or a slow provider should throw (or time out after 3 seconds): the shop then keeps the module's last answer and logs the failure, with the module and the reason. A `READY` answer is cached for 60 seconds per business; any other answer is asked again on the next request, so the module comes back as soon as it's fixed. Paying (online or at the register), the payment modules page and `setup` always ask again.

## Email: `Mailer`

```ts
interface Mailer {
  send(message: { to: string; subject: string; html: string; text: string; idempotencyKey?: string }): Promise<{ id: string }>
}
```

`@talajs/api/email/resend` is a Resend implementation over plain `fetch`. Throw on failure so the queue retries; honour `idempotencyKey` if your provider supports one (receipts use `tala-receipt/<orderId>`). Pass `render` in the consumer's `receipts` options to replace the built-in receipt layout.

## Pictures: `ImageStorage`

```ts
interface ImageStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  get(key: string): Promise<{ body: ReadableStream; contentType: string } | null>
  delete(key: string): Promise<void>
  transform?(original, options: { width: number; format: 'image/avif' | 'image/webp' | 'image/jpeg' | 'image/png' }): Promise<{ body; contentType } | null>
}
```

Pass it as `createTalaApp({ images: { storage } })`, and as `createTalaMcp({ images })` so tools can link to pictures.

- **Keys** look like `t/<tenant>/i/<image>`. `delete` must succeed when the key is already gone.
- **`transform`** resizes to `width` without enlarging, and re-encodes to `format`. Return `null` (or leave it out) to serve the original at every size. Tala caches whatever it returns at the edge, so each size is made about once.
- **The R2 implementation** is in `examples/worker/src/images.ts`. It stores originals in an R2 bucket and resizes with the Cloudflare Images binding. Costs are in [`docs/design/images.md`](design/images.md).

## Events: `hooks.onEvent`

```ts
createTalaConsumer({ db, hooks: { async onEvent(event, env) { /* … */ } } })
```

Called after the change has committed, for `order.completed`, `order.voided`, `payment.succeeded`, `payment.failed` and `refund.succeeded`. Delivery is **at least once**: after a failure the event is retried, so key any side effect on `event.id`. Throwing retries the event with backoff; after the queue's retries run out it goes to your dead-letter queue, and `redeliverEvents` (run it from a Cron Trigger) re-queues events that were never processed.
