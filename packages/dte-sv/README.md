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

**A comprobante de crédito fiscal at the register** (the buyer is usually at the counter):
1. Ring up the sale and tap **Charge**.
2. On the payment screen, tap **Business invoice**. Search by NIT, NRC or name: a business invoiced before is one tap away.
3. A new buyer: **New business**, then their NIT, NRC, legal name, economic activity (code and description), address (department, municipality and district codes, and the street) and, if they want it by email, their email. **Save and use**: the details are kept for next time.
4. Take payment as usual. The sale completes with a *comprobante de crédito fiscal* instead of a *factura*; the receipt shows its control number and QR code.

To change a sale's buyer afterwards (or turn a *factura* into a *comprobante*), open the order in the admin and **Reissue** its document: a replacement is sent, then the original is invalidated.

**Credit and debit notes:** a partial refund of a *comprobante de crédito fiscal* issues a *nota de crédito* (`05`) for the refunded amount on its own. From the order page, **Credit or debit note** issues one by hand (a price lowered or raised). A *factura* has no notes: a full refund invalidates it, and a partial one goes to the review queue.

**Emailed receipts** carry the *representación gráfica* (a PDF with the QR code, control number, generation code and stamp) and the DTE as JSON (signed, with Hacienda's stamp), when the customer gave an email.

**A customer without an email** scans the first QR code of the receipt: it opens a page where they download the same PDF and JSON, with no sign-in (Normativa 2.0, rule 11; see [the customer's page](../api#the-customers-tax-document-page) for what the operator must set). The receipt has two codes, one below the other:

| | First, larger | Second |
|---|---|---|
| Opens | The customer's page | Hacienda's public lookup |
| For | Getting the PDF and the JSON | Checking that Hacienda has the document |

Between them are the data that Hacienda asks for next to a download code: issuer, NIT, control number, generation code, stamp, model, type of transmission, date and time. At the sale the stamp says *Pendiente*, because the document is sent in the background; the page shows it some seconds later. If the wrong person has the link, a manager makes a **New link** on the order page, and the old one stops.

**Monthly reports:** Settings → Tax documents → Exports downloads the F-07 annexes for a month, in Hacienda's layout (*Manual de usuario para carga de archivo de los anexos de la declaración F-07*, v14): sales to taxpayers (annex 1: *comprobantes*, *notas de crédito* and *de débito*), sales to consumers (annex 2: *facturas* by day), and voided documents. Set the Renta codes (columns R/S and U/V) under the account's settings. Check the totals against the orders list for the same days before uploading.

**The test stage:** set **Sending** to *by hand* to sign documents without sending them: download each (or all) from **To send**, send them to Hacienda yourself, and record the answer (paste Hacienda's JSON). Progress toward Hacienda's minimums shows on the same page, and **Simulate outage** (test environment only) practises contingency: documents issued during it are reported and sent once it ends.

**Going live** needs Hacienda's minimum successful test transmissions: 90 *facturas*, 75 *comprobantes de crédito fiscal*, 5 invalidations and 5 contingency events (and, for businesses that issue them, 50 *notas de crédito* and 25 *de débito*). Then Hacienda authorizes production and the business switches its account to production (**Edit**, then **Production**). What the switch does:
- It **closes the test documents that still wait** to be sent; the dialog says how many. They stay in the history as *Closed* and are never sent. Test documents keep a *Test* label, and can't be sent again, reissued, adjusted or invalidated.
- **Production has its own control numbers**, starting at 1. Test numbers continue apart.
- **The F-07 exports contain only production documents.** In test, they contain only test ones.
- The password and the certificate stay as they are: enter the production ones in the same dialog.

**Back to test:** possible, but refused while production documents wait to be sent. Send them or record their results first. If a production sale is refunded while the account is in test, its invoice isn't invalidated: a review item says so, and you correct it after switching back to production. The same if the switch interrupts a reissue, with the replacement accepted and no confirmation that the original was invalidated: a review item names the original. Look it up at Hacienda first, then switch back to production:
- **If it's valid,** choose **Invalidate** next to it in the order's history: Hacienda gets reason 1 (error in the document) and the replacement's code, as from any reissue.
- **If it's already invalidated** (Hacienda's answer was lost), set **Sending** to *by hand*, choose **Invalidate**, record Hacienda's stamp with **Record result**, then set **Sending** back.

Until then the sale is in the F-07 export twice.

**Notes:**
- **Tax rates:** lines must be IVA 13% or exempt (0%). Set the store's prices to include tax.
- **Not yet:** export (`11`) and *sujeto excluido* (`14`) invoices, printed receipts (with the print station: today the customer scans the codes on the screen), and the files of invalidations and of credit and debit notes on the customer's page.
- Hacienda asks that the infrastructure run in jurisdictions with extradition and mutual legal assistance treaties with El Salvador; check your database's region.
