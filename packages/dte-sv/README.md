# @talajs/dte-sv

El Salvador's electronic tax documents (**DTE**, *Documentos Tributarios Electrónicos*) for [Tala](../../README.md): every completed sale gets a document signed by the business and sent to the **Ministerio de Hacienda**, which stamps it (*sello de recepción*). Built on Hacienda's *Normativa de cumplimiento* v2.0, *Manual técnico* v2.0 and published JSON schemas.

**What it issues:**
- **Factura** (`01`, schema `fe-f-v2`): consumer sales. Prices include the 13% IVA. Consumers are never asked for ID (DGII forbids it under $25,000); an email they chose to give goes on the document.
- **Comprobante de crédito fiscal** (`03`, `fe-ccf-v4`): sales to businesses registered for IVA, chosen at checkout with the buyer's saved tax details (NIT, NRC, activity, address).
- **Invalidation** events (`v3`): when a sale is refunded in full, or a document is replaced.
- **Contingency** events (`v4`): when Hacienda doesn't answer.

**How a sale works:**
1. The sale completes. In the same transaction, Tala builds the document with its control number (`DTE-01-M001P001-000000000000042`, sequential per type and point of sale) and generation code. The receipt can print the number and QR code straight away.
2. In the background, the document is signed with the business's certificate (JWS, RS512, in the Worker: no Java signer) and sent, following Hacienda's retry policy (8-second wait, status check, two more tries).
3. Hacienda's stamp is saved; the order page, the emailed receipt and the QR code's public lookup show it.

**When things go wrong:**
- **Rejected:** the document goes to the admin's **Review** queue with Hacienda's reasons. Fix the cause (usually the buyer's tax details) and **Resend**: same number, rebuilt.
- **Hacienda down:** the document is issued in contingency (deferred model) and handed over. Once Hacienda answers, Tala files the contingency event, sends the documents in a batch and collects their stamps, from the sweep.
- **Wrong details on an accepted document:** **Reissue** sends a replacement, then invalidates the original naming it.
- **Full refund:** the document is invalidated (reason "rescinded"). A partial refund on a tax-credit invoice goes to the review queue: credit notes (`05`) aren't built yet.

```ts
import { createTalaApp, createTalaConsumer, sweepFiscal } from '@talajs/api'
import { dteSv } from '@talajs/dte-sv'

const fiscal = dteSv()
const encryptionKey = (env: Env) => env.TALA_ENCRYPTION_KEY // openssl rand -base64 32

createTalaApp<Env>({ db, auth, fiscal, encryptionKey })

// The queue consumer sends each sale's document before its emailed receipt.
createTalaConsumer<Env>({ db, fiscal, encryptionKey, receipts })

// In the Cron Trigger: retries and contingencies.
await sweepFiscal(db, { fiscal, encryptionKey: env.TALA_ENCRYPTION_KEY })
```

Each business connects under **Settings → Tax documents**:
- **Issuer details** as registered at Hacienda: NIT, NRC, legal and trade names, activity code (CAT-019), address with department, municipality and district codes, phone, email.
- **The responsible person** named on events (name, DUI or other ID).
- **Hacienda's API password** and the **signing certificate** (`.crt`) with its private-key password. They are stored encrypted and never shown again; Tala checks the certificate belongs to the NIT.
- **Test or production.** Start in Hacienda's test environment.

Then each **store** gets its establishment codes (yours, e.g. `M001`, and Hacienda's), each **register** its point-of-sale codes (or the store's default, `P001`), and each **payment type** Hacienda's payment code (CAT-017; cards default to `03`, credit card).

| Option | |
|---|---|
| `mock` | `true` to try it without Hacienda: documents are signed with a throwaway key and stamped by a stand-in. Never in production. |
| `fetch`, `userAgent` | For tests, and what Hacienda sees. |

**Going live** needs Hacienda's minimum successful test transmissions: 90 *facturas*, 75 *comprobantes de crédito fiscal*, 5 invalidations and 5 contingency events. Then Hacienda authorizes production and the business switches its account to production.

**Notes:**
- **Tax rates:** lines must be IVA 13% or exempt (0%). Set the store's prices to include tax.
- **Not yet:** credit and debit notes, export and *sujeto excluido* invoices, the PDF *representación gráfica* attached to emails, and the F07 sales books.
- Hacienda asks that the infrastructure run in jurisdictions with extradition and mutual legal assistance treaties with El Salvador; check your database's region.
