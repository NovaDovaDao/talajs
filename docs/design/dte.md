# Design: fiscal documents, and El Salvador's DTE

Status: **draft for review** (2026-12-02). The café must issue electronic tax documents (Documentos Tributarios Electrónicos, DTE) to El Salvador's Ministerio de Hacienda within about two months. Scope agreed: consumer invoices (01) and tax-credit invoices (03), voiding, contingency, the receipt QR code, and the two sales books; signing inside the Worker; tax-inclusive pricing checked first.

Tala stays country-agnostic: the core gains **fiscal documents** as a generic idea (a sale gets an official document from a tax authority), and everything about Hacienda lives in a separate package, **`@talajs/dte-sv`**, the way Wompi lives in `@talajs/wompi`.

## 1. What Hacienda expects (as we understand it)

To check against the official *Normativa de cumplimiento* and *Manual técnico* (and the test environment) before relying on any detail; §8 lists what's still uncertain.

- **Every sale gets a document**, a JSON file in Hacienda's schema, signed by the business and sent to Hacienda, which answers with a **receipt stamp** (`selloRecibido`). A document only counts once it has the stamp.
- **Types we need:** `01` *Factura* (consumers; prices include the 13% IVA, not broken out) and `03` *Comprobante de Crédito Fiscal* (businesses registered for IVA; net prices with IVA separate; needs the buyer's NIT, NRC, name, business activity and address).
- **Identity of a document:** `codigoGeneracion` (a UUID, upper case) and the control number `DTE-<type>-<establishment+point of sale code>-<15-digit sequence>`, sequential per type, point of sale and year.
- **Signing:** compact JWS, `RS512`. Hacienda's certificate is an XML `.crt` file holding a Base64 PKCS#8 RSA private key, protected by a private-key password (checked as SHA-512). Hacienda's own signer is a Java service; the key can instead be imported into Web Crypto and the JWS built in the Worker.
- **API:** sign in with NIT and API password (`/seguridad/auth`, a bearer token for about a day); send (`/fesv/recepciondte`); look up (`/fesv/recepcion/consultadte`); void (`/fesv/anulardte`, an *evento de invalidación*); contingency (`/fesv/contingencia`). A test environment (`apitest.dtes.mh.gob.sv`, `ambiente: "00"`) and production (`api.dtes.mh.gob.sv`, `"01"`).
- **Contingency:** when Hacienda can't be reached, documents are still issued and handed to the customer, then sent once it's back, together with a contingency event, within a deadline (sources say 72 hours).
- **The customer gets** the printed receipt with a QR code linking to Hacienda's public lookup (it uses `codigoGeneracion` and the issue date, so it can print before the stamp arrives), and by email the JSON and a PDF (*representación gráfica*) when they give an address.
- **Going live:** the business registers in the test environment and issues a set of test documents per type before Hacienda switches it to production.
- **Sales books:** the monthly IVA return (F07) has annexes, the books of sales to consumers and to taxpayers, uploaded as CSV in Hacienda's layout. They're compiled from the issued documents.

## 2. Tax-inclusive pricing (check first)

Tala already supports it: a store's **`pricesIncludeTax`** makes prices gross, and the shared pricing (`@talajs/contracts`, `priceOrder`) extracts the tax per rate, per order. Before the DTE work, a short pass closes the gaps:
- **Orders snapshot the setting.** Today an open order reads it from the store, so changing the store setting would reprice open orders. Add `orders.prices_include_tax`, set when the order opens.
- **Receipts and order pages** say "Includes $X IVA" (the tax rate's name) instead of adding tax on top, when prices include it.
- **Per-line tax** for documents that list tax per line: spread the order's tax over its lines so the lines add up exactly to the order (largest remainder), in `@talajs/contracts` so the register and API agree.
- **Reports** already separate net, tax and gross; add a test with tax-inclusive prices.
- **Net prices for tax-credit invoices:** a `03` lists net unit prices. Derive them from the gross price at Hacienda's allowed precision; what Hacienda tolerates between per-line rounding and the totals is in §8.

## 3. Fiscal documents in Tala (generic)

**`fiscal_account`** (one per tenant and authority): the adapter (`dte-sv`), environment (`test` or `production`), settings (issuer details: NIT, NRC, legal and trade names, activity code, address, establishment type) and **encrypted secrets** (API password, certificate file, private-key password), stored like Wompi's credentials.

**Store and register codes:** stores get a fiscal establishment code and registers a point-of-sale code (Hacienda assigns them), in `store.fiscal` / `terminal.fiscal` (adapter-validated JSON). Web registers and phones without a terminal use the store's default point of sale.

**`fiscal_document`:**

| Column | Notes |
|---|---|
| `order_id`, `store_id`, `terminal_id` | |
| `kind` | The adapter's document type, e.g. `sv:01`, `sv:03`, `sv:invalidation`, `sv:contingency`. |
| `number` | The control number, assigned in the same transaction as the sequence. |
| `external_id` | `codigoGeneracion`. |
| `status` | `PENDING` (to send) → `ACCEPTED` or `REJECTED`; `CONTINGENCY` (issued, Hacienda unreachable); `VOIDED`. |
| `stamp` | `selloRecibido`. |
| `document`, `signed` | The JSON we built and the JWS we sent, kept as the legal record. |
| `response` | Hacienda's last answer (observations on rejection). |
| `qr_url`, `issued_at`, `accepted_at`, `attempts`, `next_attempt_at` | |
| `customer_tax_profile_id` | For `03`. |

**`fiscal_sequence`:** the counter behind control numbers, per tenant, store, point of sale, type and year, incremented under a row lock, so numbers never skip or repeat.

**Customers' tax details:** `customer_tax_profile` (tax ID, registration number, legal name, business activity, address, email, phone; `extra` JSON the adapter validates). A customer can have several (a person buying for two companies).

**The adapter** (`FiscalAdapter`, in `@talajs/api`, like `PaymentAdapter`):
- `kinds(order, request)`: which document a sale gets (consumer by default; tax-credit when asked at checkout);
- `build(order, ctx)` → the document and its QR link;
- `sign(document, account)`, `send(signed, account)` → accepted, rejected (with reasons) or unreachable;
- `void(document, reason, account)`, `contingency(documents, account)`;
- `receipt(document)` → the lines and QR to print and email;
- `exports`: the sales books.

**Flow:**
1. The sale completes. If the tenant has a fiscal account, the API creates the `fiscal_document` (number, `codigoGeneracion`, built JSON, QR) **in the same transaction**, so a completed sale always has its document.
2. The events queue signs and sends it. The register doesn't wait: the receipt prints the number and QR straight away; the stamp follows on the order page and the emailed copy.
3. **Hacienda unreachable** (timeouts, 5xx): the document becomes `CONTINGENCY`. The existing 10-minute sweep retries; once Hacienda answers, it files the contingency event, then sends the documents. A review item appears if the deadline is getting close.
4. **Rejected:** a `FISCAL` review item with Hacienda's reasons (usually a bad customer tax detail). A manager fixes the cause and **reissues**.
5. **Voided order or full refund:** an invalidation event, within Hacienda's window; partial refunds on a `03` need a credit note (`05`), which comes later (§7). Until then, partial refunds on a `03` show a warning.

**At checkout:** a **Business invoice** choice on the payment screen picks or adds a customer's tax details; without it, the sale gets a consumer invoice. A customer email sends the document by email.

**In the admin:**
- **Settings → Tax documents**: connect (test or production), upload the certificate, issuer details, establishment and point-of-sale codes, a **Check connection** button.
- **Order page:** the document, its status, stamp and QR, with Retry, Reissue and Void.
- **Tax documents** list with filters by status and type, and the **sales books** export by month.
- **Review queue:** rejections and contingency deadlines.
- **Customers:** tax details.

## 4. `@talajs/dte-sv`

- **Documents:** builders for `01` and `03` (and the invalidation and contingency events), checked in tests against **Hacienda's published JSON schemas** (vendored with their version). Including the amount in Spanish words (`totalLetras`) and the catalogs we need (departments and municipalities, units, document types, activity codes).
- **Signing in the Worker:** parse the `.crt` XML, check the private-key password's SHA-512, import the PKCS#8 key with Web Crypto (`RSASSA-PKCS1-v1_5`, SHA-512) and build the compact JWS. Tests sign with a generated test key and verify; then the test environment confirms Hacienda accepts our signatures. If it doesn't and we can't find why, Hacienda's Java signer in a small container is the fallback.
- **Client:** sign in (token cached until it expires), send, look up, void, contingency; timeouts short enough to fall into contingency rather than hang.
- **The representación gráfica:** a PDF built in the Worker (`pdf-lib`), with the QR code.
- **Sales books:** the consumer book and the taxpayer book as CSV in Hacienda's F07 annex layout, from accepted documents.
- **`mock` option** like Wompi's: accepts everything, stamps with a fake seal, for local work and the example.
- **Test batch:** a script that issues the documents Hacienda asks for in the test environment, to get the café approved for production.

## 5. Tests

- **Pricing:** tax-inclusive orders, per-line spread adds up, snapshot survives a store change.
- **Core:** a completed sale gets exactly one document with the next number; numbers are gapless under concurrent sales; unreachable → contingency → sent; rejected → review item → reissue; void; tenant isolation; secrets never returned by the API.
- **`dte-sv`:** documents valid against the schemas (consumer, business, mixed rates, modifiers, discounts if any, tips excluded); `totalLetras`; JWS verifies; the certificate parser rejects a wrong password; the client against a fake Hacienda.
- **Admin and register:** Business invoice at checkout; settings form (browser tests).
- **The real test environment,** by hand: our documents accepted, voided, contingency filed.

## 6. What you'll need from Hacienda

- Registration in the **test environment**: the API password and the test certificate (`.crt`) with its private-key password.
- The **establishment and point-of-sale codes** for the café.
- The café's **issuer details** as registered (NIT, NRC, legal and trade names, activity code, address).
- Later, the same for production.

The secrets go into the admin's settings, encrypted; I never need to see them. For local tests I'll use a self-generated test certificate.

## 7. Plan

1. **Tax-inclusive pass** (§2), small.
2. **Fiscal core and `dte-sv` against the test environment:** `01` and `03`, signing, sending, contingency, voiding, receipt QR, the admin screens. Then the café's test batch.
3. **Production switch-over,** with the café.
4. **Sales books and PDFs** (can overlap with 3).
5. **Later:** credit notes (`05`) for partial refunds on `03`, debit notes (`06`), export (`11`) and *sujeto excluido* (`14`) if the café needs them.

## 8. To confirm against the official documents and the test environment

- The schema versions in force (sources mention *Normativa* 2.0), and each type's required fields.
- When a consumer invoice needs the buyer's identity (sources disagree around the $25,000 threshold).
- The exact control number layout (sources disagree on the establishment and point-of-sale part) and whether the sequence resets each year.
- Rounding: precision of unit prices and the tolerance between lines and totals.
- Contingency deadlines (event and documents) and the invalidation window per type.
- Whether a rejected document is resent with the same control number or a new one.
- How many test documents per type Hacienda requires before production.
- The F07 annex CSV layouts.

## 9. Decisions

Agreed: the scope at the top, signing in the Worker, tax-inclusive pricing first, a separate `@talajs/dte-sv` package. For review:
1. **A document per sale is created with the sale** (same transaction), and sent in the background; the register never waits for Hacienda.
2. **Tax-credit invoices** chosen at checkout ("Business invoice"), with customers' tax details saved for next time.
3. **Rejections and contingency deadlines** go to the review queue.
4. **Partial refunds on a `03`** warn until credit notes come.
5. **PDFs** built in the Worker, emailed with the JSON when the customer gives an address.

## Sources

Community and vendor material, to be checked against Hacienda's own documents: [mh-dte-signer](https://github.com/GeovanyMarroquin/mh-dte-signer), [test certificate generator](https://gist.github.com/mcalero11/03af55c0e9872407b121dd77cc41f833), [Normativa DTE 2.0 explained](https://dte.raudacloud.com/guia/normativa), [Odoo DTE module guide](https://pokutsoft.com/manuals/l10n_sv_mh_dte_einvoice_en.pdf), [contingency](https://facxi.com/blog/contingencia-electronica-dte-el-salvador), [consumer invoice](https://facturapremium.com/caracteristicas/factura-consumidor-final).
