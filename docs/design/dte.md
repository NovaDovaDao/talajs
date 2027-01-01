# Design: fiscal documents, and El Salvador's DTE

Status: **agreed** (2026-12-02), details checked against Hacienda's own documents. The café must issue electronic tax documents (Documentos Tributarios Electrónicos, DTE) to El Salvador's Ministerio de Hacienda within about two months. Scope: consumer invoices (`01`) and tax-credit invoices (`03`), invalidation, contingency, the receipt QR code and the two sales books; signing inside the Worker; tax-inclusive pricing checked first.

Tala stays country-agnostic: the core gains **fiscal documents** as a generic idea (a sale gets an official document from a tax authority), and everything about Hacienda lives in a separate package, **`@talajs/dte-sv`**, the way Wompi lives in `@talajs/wompi`.

## 1. What Hacienda requires

From the *Normativa de cumplimiento* v2.0, the *Manual funcional del sistema de transmisión* v2.0, the *Manual técnico para la integración* v2.0 (May 2026), the published JSON schemas and Hacienda's own signer's source, all from [factura.gob.sv](https://factura.gob.sv/informacion-tecnica-y-funcional/).

**Documents.** Every sale gets a JSON document in Hacienda's schema, signed and sent to Hacienda before it's handed over ("modelo previo"). Hacienda answers with a **receipt stamp** (`selloRecibido`); only then is it a DTE.
- `01` *Factura* (schema `fe-f-v2`, `version: 2`): consumers. Prices include the 13% IVA (`ivaItem` per line, `totalIva` in the summary). The buyer (`receptor`) is optional, and **businesses must not ask consumers for ID or email on sales under $25,000** (DGII notice of 2024-09-05).
- `03` *Comprobante de Crédito Fiscal* (`fe-ccf-v4`, `version: 4`): businesses registered for IVA. Net prices, IVA as a summary tax (`tributos` code `20`); the buyer's NIT, NRC, name, activity, address, phone and email are required.
- Addresses use department, municipality **and district** codes (the 2024 municipal reform), from Hacienda's catalogs.
- Each line has an item type (goods, services, both), a unit of measure (catalog CAT-014), and the summary lists payments by Hacienda's payment codes (CAT-017: cash, cards, transfer…).

**Identity.** `codigoGeneracion`: a UUID v4, upper case. Control number: `DTE-<type>-<establishment><point of sale>-<15 digits>`, 31 characters; the establishment is `M`, `B`, `S` or `P` plus 3 digits (e.g. `M001`), the point of sale `P` plus 3 digits (e.g. `P001`). The 15 digits are sequential per type, establishment and point of sale and **must not repeat within a calendar year**.

**Rounding.** Line fields up to 8 decimals, summary fields 2 decimals (half up); the summary may differ from the sum of lines by **±$0.01**. Dates may be at most a day after transmission (30 minutes at the end of a tax period).

**Signing.** Compact JWS with header `{"alg":"RS512"}` over the document's JSON. Hacienda's certificate is an XML `.crt` file whose `privateKey/encodied` holds a Base64 PKCS#8 RSA key; the private-key password is checked as the lower-case hex SHA-512 of the password against `privateKey/clave`. Web Crypto in the Worker does all of this.

**API** (test `https://apitest.dtes.mh.gob.sv`, production `https://api.dtes.mh.gob.sv`; `ambiente` `"00"` or `"01"`; exact paths, no trailing slash):
- `POST /seguridad/auth` (form: `user` = NIT, `pwd`) → `body.token`, already prefixed `Bearer `; request one a day.
- `POST /fesv/recepciondte` `{ ambiente, idEnvio, version, tipoDte, documento: <JWS>, codigoGeneracion }` → `estado` `PROCESADO` with `selloRecibido` (possibly with `observaciones`), or `RECHAZADO` (HTTP 400) with `codigoMsg`, `descripcionMsg` and `observaciones`.
- `POST /fesv/recepcion/consultadte` `{ nitEmisor, tdte, codigoGeneracion }`: a document's status.
- `POST /fesv/recepcionlote` `{ ambiente, idEnvio, version, nitEmisor, documentos: [<JWS>…] }` (≤100) → `codigoLote`; `GET /fesv/recepcion/consultadtelote/{codigoLote}` → `procesados` / `rechazados`.
- `POST /fesv/contingencia` `{ nit, documento: <JWS> }`; `POST /fesv/anulardte` `{ ambiente, idEnvio, version, documento: <JWS> }`.

**Retry policy, then contingency.** If Hacienda doesn't answer within **8 seconds**: ask for the document's status; if it wasn't received, resend, at most twice more. If that fails, the business works **in contingency**: documents are generated with `tipoModelo: 2` (deferred), `tipoOperacion: 2` (contingency) and a contingency type (CAT-005), signed and handed over without a stamp. Once the cause is over, the business sends a **contingency event** listing them (≤1000, within **24 hours**), then, once the event is stamped, the documents themselves **as a batch** within **72 hours**, unchanged.

**Invalidation.** An event per document; reasons (CAT-024): `1` error in the document, `2` the sale was rescinded, `3` other. For `1` and `3`, the replacement document must be issued and stamped first, and the event names it. Deadlines: `01` within **3 months** of its stamp; `03` until the **10th business day of the next month**. Late invalidations aren't stamped.

**Events** name a responsible person (name, ID type and number) for the establishment.

**The customer gets** a *representación gráfica* (PDF or similar, layout up to the business, required fields per the Normativa's annexes) with a **QR code** to `https://admin.factura.gob.sv/consultaPublica?ambiente=<00|01>&codGen=<codigoGeneracion>&fechaEmi=<yyyy-mm-dd>`, and the JSON with its signature and stamp. Digital delivery is the norm (email, messaging, a download link); printing is allowed.

**Going live** needs successful test transmissions: **90 `01`, 75 `03`, 5 invalidations and 5 contingency events**, then Hacienda authorizes production.

**Hosting.** Hacienda asks that the infrastructure run in jurisdictions with extradition and mutual legal assistance treaties with El Salvador. Cloudflare and a US or EU database region should qualify; worth confirming for the café's database region.

**Sales books.** The monthly IVA return (F07) annexes, the books of sales to consumers and to taxpayers, are uploaded as CSV in Hacienda's layout, compiled from the issued documents.

## 2. Tax-inclusive pricing (done first)

Tala already had it: a store's `pricesIncludeTax` makes prices gross, and `priceOrder` extracts the tax per rate, per order. The short pass:
- **Orders snapshot the setting** (`orders.prices_include_tax`, migration 0009), so changing the store setting never reprices open orders.
- **Receipts, emails and the register** show "Includes tax" instead of adding tax on top; the admin order page labels the figures.
- **Per-line tax shares** (`PricedLine.taxMinor`): the order's tax spread over its lines, largest remainder, adding up exactly. They become `ivaItem` on consumer invoices, well within Hacienda's ±$0.01.
- **Net prices for `03`** are derived from the gross price at 8 decimals.

## 3. Fiscal documents in Tala (generic)

**`fiscal_account`** (one per tenant): the adapter (`dte-sv`), environment (`test` or `production`), settings (issuer details; the responsible person for events; defaults such as item type and unit) and **encrypted secrets** (API password, certificate file, private-key password), stored like Wompi's credentials. A **Check connection** signs in and checks the certificate's password.

**Codes on stores, registers and payment types** (adapter-validated JSON `fiscal` on each): the establishment code and Hacienda's establishment ID per store; the point-of-sale code per register (web registers and phones use the store's default point of sale); Hacienda's payment code per payment type (cash is built in).

**`fiscal_document`:**

| Column | Notes |
|---|---|
| `order_id`, `store_id`, `terminal_id` | Null for events that aren't about one order. |
| `kind` | `sv:01`, `sv:03`, `sv:invalidation`, `sv:contingency`. |
| `number`, `external_id` | Control number, `codigoGeneracion`. |
| `status` | `PENDING` → `ACCEPTED` or `REJECTED`; `CONTINGENCY` (issued, waiting for the event and batch); `VOIDED` (invalidation accepted); `MANUAL` (signed, to send by hand); `CLOSED` (a test document that still waited at the change to production: final, never sent; see "Test and production"). |
| `production` | The environment it was issued in. Set when the row is created, never changed, and without a default. |
| `stamp` | `selloRecibido`. |
| `document`, `signed` | The JSON and the JWS, the legal record. |
| `response` | Hacienda's last answer. |
| `replaces_id`, `voided_by_id` | Reissues and invalidations. |
| `issued_at`, `accepted_at`, `attempts`, `next_attempt_at`, `qr_url` | `next_attempt_at` on a `PENDING` document is when to send it. On an `ACCEPTED` invoice it means that its refunds have tax work to do (step 7 below). |
| `customer_tax_profile_id` | For `03`. |

**`fiscal_sequence`:** per tenant, environment, store, point of sale and type, incremented under a row lock; never resets (numbers can't repeat in a year). Production uses the adapter's key (`01:M001P001`), test the same key behind `@test/`.

**Customers' tax details:** `customer_tax_profile` (tax ID, registration number, legal and trade names, activity, address, email, phone; `extra` JSON validated by the adapter). A customer can have several.

**The adapter** (`FiscalAdapter`, in `@talajs/api`, like `PaymentAdapter`): `build(order, ctx)` → document and QR; `send(documents, account)` → per document accepted / rejected / unreachable; `contingency(...)`, `invalidate(...)`, `receipt(document)` (what to print and email), `exports` (sales books), and `validate*` for the settings, codes and tax profiles.

**Flow:**
1. **The sale completes.** If the tenant has a fiscal account, the API creates the `fiscal_document` with its number, `codigoGeneracion`, JSON and QR **in the same transaction**. A completed sale always has its document.
2. **The events queue signs and sends it,** with Hacienda's retry policy. The register doesn't wait: the receipt prints the control number and QR straight away; the stamp follows on the order page and in the email.
3. **Hacienda unreachable:** the document is rebuilt as a contingency document (same number and `codigoGeneracion`, deferred model), status `CONTINGENCY`. The 10-minute sweep checks Hacienda; when it answers, it files the contingency event, then sends the batch and polls for the results. A review item appears if the 24-hour deadline gets close.
4. **Rejected:** a `FISCAL` review item with Hacienda's reasons. A manager fixes the cause (usually a customer's tax details) and **resends**, which rebuilds the document.
5. **Fix an accepted document** (wrong customer details): **Reissue** issues a replacement, then invalidates the original (reason `1`).
6. **Voided order or full refund:** invalidation with reason `2`, within the deadline; the admin shows the deadline on the order. Partial refunds on a `03` need a credit note (`05`), which comes later; until then they warn.
7. **Refunds wait for their turn.** A refund sets `next_attempt_at` on the order's invoice; so does the authority's answer about an invoice that was refunded while it waited. `settleRefunds` then invalidates the invoice (full refund) or issues one note for each partial refund, and clears it. If the authority doesn't answer, the sweep tries again 10 minutes later. If it refuses, or the document takes no notes, a review item tells a person. Locks on the order's documents keep two workers from making two notes for one refund. Before anyone asks for an invalidation (a refund, a reissue or a person), it takes a two-minute lease on the document in the same column, so nobody else asks while that request is on its way; a reissue that finds the original held leaves it to the holder, and the sweep finishes it if that fails. A second request can still follow a refusal: when a full refund invalidates the replacement while the reissue asks about the original, the authority refuses, the person gets a 422, and the next sweep asks again without the replacement. An invoice always shows the full sale: only refunds from before the sale completed are taken off its payments. An invoice with a live note for a refund can't be reissued until the note is invalidated.

### Test and production

An account is in one environment at a time. A document belongs for good to the one it was issued in (`fiscal_document.production`). **Tala sends, changes, counts and exports a document only when the two are the same.** The rule lives in one module, `packages/api/src/domain/fiscal-environment.ts`: queries select with `inEnvironment`, and a stored document reaches the adapter only through `authorityFor`, which checks it again. New code that sends or changes a document uses both.

- **The change to production** closes the test documents that still wait (`PENDING`, `MANUAL`, `CONTINGENCY`): status `CLOSED`, everything else kept. Open review items of test documents are resolved. The admin says how many before, and the audit log after. The sweep does the same for accounts that changed before 0.23.
- **The change back to test** needs `production: false` in the request, and is refused while production documents wait: they have legal deadlines.
- **Refunds in the other environment:** a test sale refunded in production needs nothing. A production sale refunded in test makes a review item (`other_environment`), because the invalidation or credit note is still due. The change back to production makes that work due, the next sweep does it, and the item closes.
- **A reissue interrupted by the change to test:** the replacement was accepted, and Tala has no confirmation that the original was invalidated, so the sale can count twice. The change makes one review item (`original_still_valid`) for each such original under the same lock, with a constant number of queries, and the reissue answers with its text. This includes an original whose replacement was itself replaced: the item names the newest valid document. Back in production, **Invalidate** in the order's history voids the original, and that closes the item. If Hacienda already invalidated it and only the answer was lost, **Invalidate** records that when Hacienda's answer clearly names the original; if not, do it with **Sending** set to *by hand* and record the stamp.
- **An invalidation whose answer was lost** (a timeout, or a worker that was killed): the next request is refused with code `015`, *DOCUMENTO SE ENCUENTRA INVALIDADO*. Only a clear answer is proof: `RECHAZADO` for this event, code 15, and no text but the manual's, with at most the name of one of the document's own fields before it (required in a reissue, whose event also names the replacement). Tala then records the event as accepted without a stamp, with the reason in `last_error`, and the document as `VOIDED`. Anything else (another document's code, `codigoGeneracionR`, another environment or reason, a missing part, or an acceptance that names another event, document or environment) leaves the document as it is, and a review item says what to do. The same rule reads answers that a person pastes. `consultadte` can't help: the manual (v2.0, §4.3.1) gives it no state for an invalidated document and no stamp of an invalidation.
- **Invalidating by hand:** a document with an accepted replacement in the same environment gets reason `1`, naming the newest one, as from a reissue. Any other document gets reason `2`.
- **Numbers:** each environment has its own counters. Before 0.23 they shared one. A test counter continues from it, and the first change to production without a production document moves it to test, so production starts at 1. When a production document exists, the counter stays with production: a production number never repeats.
- **At the same time:** each transaction that creates or changes a document locks the account row first (`FOR SHARE`), and `PUT /fiscal` takes it `FOR UPDATE`. An answer is written only on a document that still has the status it was sent with, so a late answer never reopens a closed one.

**At checkout:** a **Business invoice** choice on the payment screen picks or adds a customer's tax details; without it, the sale gets a consumer invoice with no buyer details. An email, if the customer offers one, gets the PDF and JSON.

**In the admin:**
- **Settings → Tax documents:** connect (test or production), upload the certificate, issuer details, responsible person, codes, **Check connection**.
- **Order page:** the document, status, stamp and QR; Resend, Reissue, Invalidate; deadlines.
- **Tax documents:** list by status and type; **sales books** export by month.
- **Review queue:** rejections, contingency deadlines.
- **Customers:** tax details.

## 4. `@talajs/dte-sv`

- **Documents:** builders for `01` and `03`, the invalidation and the contingency event, checked in tests against **Hacienda's JSON schemas** (vendored, with their versions) and the arithmetic rules. Includes `totalLetras` (the amount in Spanish words) and the catalogs we need (departments, municipalities and districts; units; payment codes; activity codes).
- **Signing** in the Worker (§1). Tests sign with a generated certificate in Hacienda's XML format and verify; the test environment then confirms Hacienda accepts our signatures. Hacienda's Java signer in a small container stays the fallback.
- **Client:** sign in (token cached for the day), send, status, batch and batch results, contingency, invalidation; Hacienda's retry policy and 8-second timeout.
- **The representación gráfica:** a PDF built in the Worker (`pdf-lib`) with the QR code.
- **Sales books:** CSV in the F07 annex layouts, from accepted documents.
- **`mock` option** like Wompi's, for local work and the example.
- **Test batch:** a script that issues Hacienda's required test transmissions in the test environment.

## 5. Tests

- **Pricing:** done (snapshot, included tax shown, per-line shares).
- **Core:** a completed sale gets exactly one document with the next number; numbers never repeat under concurrent sales; unreachable → contingency → event → batch → accepted; rejected → review item → resend; reissue then invalidate; tenant isolation; secrets never returned.
- **`dte-sv`:** documents valid against the schemas and within the ±$0.01 rule (consumer, business, mixed rates, modifiers, several payments; tips excluded); `totalLetras`; JWS verifies; wrong certificate password refused; client against a fake Hacienda including timeouts and the retry policy.
- **Admin and register:** Business invoice at checkout; settings (browser tests).
- **Hacienda's test environment,** by hand, then the test batch.

## 6. What the café needs from Hacienda

- **Access to the test environment** (*Solicitud de ingreso al ambiente para pruebas*): the API password, and the certificate (`.crt`) with its private-key password (*Manual de acreditamiento*).
- **The establishment and point-of-sale codes** registered for the café.
- **The issuer details** as registered (NIT, NRC, legal and trade names, activity code, address with district, phone, email), and the **responsible person** for events.
- Later, the same for production, after the test batch.

The secrets go into the admin settings, encrypted; I never need to see them. Until then, tests use a self-generated certificate and the mock.

## 7. Plan

1. **Tax-inclusive pass** (§2). Done.
2. **Fiscal core and `dte-sv`:** `01` and `03`, signing, sending, retry and contingency, invalidation, reissue, receipt QR, the admin screens. Built and tested against the mock (2026-12-03); next, Hacienda's test environment once the café has access.
3. **The café's test batch,** then **production**.
4. **Sales books and PDFs** (alongside 3).
5. **Later:** credit notes (`05`) for partial refunds on `03`, debit notes (`06`), export (`11`), *sujeto excluido* (`14`).

## 8. Still to confirm

- The F07 annex CSV layouts (published with the F07, not in the DTE documents).
- Whether a rejected document is resent with the same control number (the manual says it's returned "for correction and resending", which reads as yes).
- The café's database region against Hacienda's hosting requirement.

## 9. Decisions

1. A document per sale, created with the sale, sent in the background; the register never waits for Hacienda.
2. Business invoices chosen at checkout, with customers' tax details saved; consumers are never asked for ID.
3. Rejections and contingency deadlines go to the review queue.
4. Partial refunds on a `03` warn until credit notes come.
5. PDFs built in the Worker, emailed with the JSON when the customer gives an address.
