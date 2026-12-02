# @talajs/wompi

[Wompi](https://wompi.sv) (El Salvador) for [Tala](../../README.md): card payments on a Wompi **payment link**. The register shows a QR code, the customer pays by card on Wompi's page, and Tala sees the payment through Wompi's webhook (and by asking Wompi while the register waits).

**How a payment works:**
1. At the register, **Charge → Wompi → Show QR code**. Tala creates a payment link for exactly that amount, which can be paid once.
2. The customer scans the QR code with their phone's camera and pays by card on Wompi's page.
3. Wompi notifies Tala's webhook. Tala checks the signature, then **asks Wompi** for the link's transactions: only an approved payment for the exact amount settles the order. The webhook's own body is never trusted.
4. The register also asks Wompi every few seconds while the QR code is up, so it doesn't depend on the webhook alone.

**What else it does:**
- **Expiry and cancel:** a link not paid within 15 minutes, or canceled at the register, is deactivated at Wompi. If Wompi says it was paid at the last moment, the payment counts instead.
- **Late payments:** if a customer somehow pays after Tala canceled the payment, it goes to the review queue for a manager to refund or take. It's never lost.
- **Confirming by hand:** if Wompi's confirmation never arrives but the business can see the payment in its Wompi panel, a manager can confirm it at the register with the reference. It's recorded as an external payment, and logged.
- **Refunds** are made in the Wompi panel; Wompi doesn't offer refunds through its API. Record them in Tala as usual, and the admin reminds you to make them at Wompi.

```ts
import { createTalaApp, sweepCheckouts } from '@talajs/api'
import { wompi } from '@talajs/wompi'

const payments = (env: Env) => [
  wompi({ webhookUrl: `${env.PUBLIC_ORIGIN}/tala/v1/webhooks/wompi` }),
]

createTalaApp<Env>({
  db,
  auth,
  payments,
  encryptionKey: (env) => env.TALA_ENCRYPTION_KEY, // openssl rand -base64 32
})

// In the Cron Trigger: expire unpaid links, asking Wompi first.
await sweepCheckouts(db, { payments: payments(env), encryptionKey: env.TALA_ENCRYPTION_KEY })
```

Each business connects its own Wompi account in the admin under **Payments → Wompi**: the **App ID** and **API Secret** from the Wompi panel (open the business, then its API details). The secret is stored encrypted and never shown again.

| Option | |
|---|---|
| `webhookUrl` | Required. Tala's webhook route, reachable from the internet: `<public origin>/<api mount>/v1/webhooks/wompi`. Set on every payment link, so nothing needs configuring in the Wompi panel. |
| `mock` | `true` to try it without a Wompi account: nothing is sent to Wompi, and the customer's page offers Approve and Decline. Never in production. |
| `apiUrl`, `tokenUrl`, `fetch` | For tests. Default `https://api.wompi.sv` and `https://id.wompi.sv/connect/token`. |

**Notes:**
- **US dollars only.** A store in another currency can't offer Wompi.
- **Test mode:** a business that's still in development at Wompi gets test payments: Wompi approves every card (CVV `111` declines) and no money moves. The admin says so; switch the business to production in the Wompi panel.
- **Card payments only** for now. Wompi's other options (Puntos Agrícola, instalments, Bitcoin, QuickPay) are off on the links Tala creates.
- If something sits in front of the Worker (a WAF, bot protection), let Wompi reach `POST /tala/v1/webhooks/wompi`. The signature is in the `wompi_hash` header.
