# Design: a page where customers download their tax document

Line numbers are those of `main` at commit `71b718d`, the merge of BAD-63. The names that this plan takes
from BAD-63 were compared with that commit: see Risks.

## Context

### Claims in the ticket

| Claim | Result |
|---|---|
| A customer without an email cannot get the files | **Correct.** Only `sendReceipt` (`packages/api/src/events/consumer.ts`) gives `attachments` to a customer, and it stops when there is no address. The download routes need a manager. |
| The receipt QR code opens Hacienda's lookup page | **Correct.** `receipt.tsx:127` shows `order.fiscal.qrUrl`, which `lookupUrl` in `dte-sv` makes. |
| Rule 11 permits a secure download page with a link or QR code | **Correct.** N 11, p. 23. |
| Failure to deliver has penalties | **Correct.** N 11, p. 24: "dará lugar a las sanciones establecidas en el Código Tributario". |

### Facts that the ticket does not contain

1. **Hacienda requires more data on the receipt.** When delivery is by download page, N annex I rule 4
   (p. 43) wants the business to give at least: issuer name and NIT, model and type of transmission,
   date and time, generation code, stamp, QR code of the page, and a short instruction. The receipt does
   not show the first three today. This change adds them (decision 8).
2. **The page must be available "en todo momento"** and give "acceso seguro y exclusivo" (N 11, p. 23).
   So a link with an end date is not permitted.
3. **The register does not print receipts.** `ReceiptSheet` is a panel on the screen; the only print
   function is the close-out report. The customer scans the screen. The layout is made for narrow paper
   now, so that a print station can use it later.
4. **A document in contingency has no stored signature** until its batch is sent
   (`domain/fiscal.ts`, `signed: null` after `defer`). The emailed JSON then has no signature.
   See Follow-up.

### Sources

Page: <https://factura.gob.sv/informacion-tecnica-y-funcional/>. Read on 2026-12-31.

| Name | Document | Address |
|---|---|---|
| **N** | *Normativa de Cumplimiento de los DTE*, version 2.0, 25 May 2026, SHA-256 `89b275140f8090d9641925ad3c66951e91318d357cda6d42a7451529ab840abf` | <https://factura.gob.sv/?wpdmdl=4728> |
| **MF** | *Manual Funcional del Sistema de Transmisión*, version 2.0, SHA-256 `48db018059138c9ed1bae70a736740f46eb0698e986fd768a4b20ea0cfbd9910` | <https://factura.gob.sv/?wpdmdl=4726> |

**N** is a scan. The rules below come from reading the page images.

| Rule | Place |
|---|---|
| The customer gets the JSON file and its printed form. This also applies to invalidation and return events. | N 11, p. 23 |
| A customer who gives no contact data can get them from a secure download page, by URL or QR code | N 11, p. 23 |
| After the business closes, its download page stays for 60 business days | N 11, p. 23 |
| Normal transmission: deliver with the stamp. Contingency: deliver signed, without it. | N 11.1 and 11.2, p. 24 |
| A printed form made in the test environment must say that it has no legal value | N 11.3, p. 25 |
| The business keeps documents for the period of article 147 of the *Código Tributario* | N 12, p. 26 |
| The business is responsible for leaks of personal data | N 12.2, p. 27 |
| The printed form (the PDF) has the QR code of Hacienda's lookup page | N 14, p. 34 |
| The JSON contains the document, `firmaElectronica` and `selloRecibido` | N annex I, 4.1, p. 43 |
| A web service for downloads is a permitted means of delivery | MF IV, p. 6 |

**Not confirmed from an official text:** the length of the period (article 147) and the amount of the
penalty (article 239-A). The site of the Legislative Assembly could not be read. Secondary sources say
10 years, and 50 % of the sale with a minimum of two monthly minimum wages. No decision uses these
numbers.

## Goals / Non-Goals

**Goals:** the five "done when" points of BAD-64, and the receipt data of N annex I rule 4.

**Non-Goals:** the files of events and credit notes, an email with the link, printing, a page address
for each shop, a count of visits.

## Decisions

### 1. The link is a random token on the order

`order.document_token`: 16 bytes from `crypto.getRandomValues`, as 32 lowercase hexadecimal digits.
Nullable, unique.

- **On the order, not on the document:** the customer has one receipt for one sale. A reissue makes a new
  document, and the printed code must continue to work.
- **Random, not signed:** a signed value (HMAC of the order id) needs no column for the token. But each
  printed receipt then depends on one key: a new key breaks all links, and a stolen key opens all
  documents. It also needs a version column to cancel one link, and a longer code.
- **128 bits:** at the limit of 60 requests in a minute, a guess is not possible in practice, also with
  many addresses and millions of sales.
- **Hexadecimal:** Cloudflare replaces a part of a URL with `REDACTED` in Worker logs when it has 32 or
  more hexadecimal digits
  ([source](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)). The base64url form
  of the checkout token does not always match that rule.
- **Stored as text, not as a hash:** the register and the admin must show the code again. A hash protects
  little here, because a person who can read this column can also read the documents.

`issueForOrder` (`domain/fiscal.ts:514`) sets the token after it creates the document, in the same
transaction, where `document_token` is null. It makes no network call, so the sale path does not change.
For an offline sale the savepoint in `sync.ts` also covers it.

### 2. No end date

N 11 wants the page at all times. The link works while the order exists. It does not look at
`tenant.disabledAt` or at the status of the tax account, because of the 60 days after a business closes.

### 3. "New link" cancels the old one

`POST /v1/tenants/{tenantId}/orders/{id}/document-link`, role `MANAGER`, no body, returns the `Order`.
It writes a new token over the old one. The old value is then nowhere in the database, so a canceled
link is an unknown link, with the same code path and the same answer.

- There is no "cancel" without a new link. The customer keeps the right to the document.
- The admin tells the manager to give the new link to the right customer.
- **Old sales:** the same action makes the first link. There is no backfill: nobody has a receipt with
  that code, and a link that nobody needs is only a risk.
- 409 `invalid_state` when the sale has no invoice: "This sale has no tax document."
- Audit: `order.document_link_replaced`, with the order number only.

### 4. The API serves the page, as HTML without script

Public routes in `createTalaApp`, before the authentication, next to `/v1/public/images`:

| Route | Answer |
|---|---|
| `GET /v1/public/documents/{token}` | The page |
| `GET /v1/public/documents/{token}/pdf` | The first `application/pdf` of `attachments` |
| `GET /v1/public/documents/{token}/json` | The first `application/json` of `attachments` |

Why not the checkout page (`serveCheckout`, React): it needs script, it can load language packs and styles
from other hosts, and each operator has to add Spanish. This page needs none of that. Each deployment gets
it with the upgrade.

- New files: `routes/documents.ts` (thin), `domain/document-page.ts` (find, choose, files) and
  `domain/document-page-html.ts` (a pure function from a view to HTML). Each value goes through
  `escapeHtml`. Three files have a copy of it (`email/receipt.ts`, `email/online.ts`,
  `domain/invitations.ts`); move it to `lib/html.ts` and use it in all.
- The routes are plain Hono routes, not in the OpenAPI document. They catch their own errors, because the
  error handler of the app answers JSON.
- The token is checked with `/^[0-9a-f]{32}$/` first, then the limit, then the database.
- Links in the page are relative (`<token>/pdf`), so each mount path works.
- The page does not make the PDF. Only a file request does.

**Address:** `documents: { url }` in `TalaAppOptions`, a `Configurable<string, E>` as `checkout.url`. The
default is this API's own `/v1/public/documents`, from the request, as `imageServices` does. A deployment
with more than one host must set it, because an order that an operator opens on the operator host would get
a link behind Cloudflare Access. The example sets
`${env.PUBLIC_ORIGIN}/tala/v1/public/documents`.

**Each shop:** Tala has one public host for each deployment, so all shops share the address and the page
shows the name of the business. The README says: this host is printed on receipts, so keep it, use HTTPS,
and keep the path outside Cloudflare Access.

### 5. Which document, and which state

A pure function gets the invoices of the order (`kind` in `adapter.kinds`), newest first, and applies the
rule of the specification. It is not `orderDocument`: that one returns the newest document that is not
voided, which during a reissue is the replacement without a stamp, while the original is still valid.

| Shown document | State | Files | Spanish | English |
|---|---|---|---|---|
| `ACCEPTED` | Ready | Yes | Tu documento está listo. | Your document is ready. |
| `PENDING`, `MANUAL` | Waiting | No | Tu documento todavía no tiene el sello de la autoridad tributaria. Abre este enlace más tarde. | Your document doesn't have the tax authority's stamp yet. Open this link again later. |
| `CONTINGENCY` | Waiting | No | La autoridad tributaria no responde en este momento. El negocio enviará tu documento cuando responda. Abre este enlace más tarde. | The tax authority isn't answering right now. The business will send your document when it does. Open this link again later. |
| `REJECTED` | Correction | No | La autoridad tributaria no aceptó este documento. El negocio debe corregirlo. Abre este enlace más tarde o pregunta al negocio. | The tax authority didn't accept this document. The business has to correct it. Open this link again later, or ask the business. |
| `VOIDED` | Invalidated | If stamped | Este documento fue invalidado. No lo uses para tus impuestos. | This document was invalidated. Don't use it for your taxes. |
| `CLOSED` | Closed test | No | Este documento era una prueba y está cerrado. | This document was a test and is closed. |
| none | Unknown link (404) | No | No encontramos este documento. Revisa el enlace o pide uno nuevo al negocio. | We can't find this document. Check the link, or ask the business for a new one. |

More lines, when they apply:

| When | Spanish | English |
|---|---|---|
| `production: false` | Documento de prueba, sin validez legal. | Test document, with no legal value. |
| The shown invoice has `relatedId` | Este documento reemplaza a uno anterior. | This document replaces an earlier one. |
| Accepted, and a newer invoice is not voided | El negocio está corrigiendo este documento. | The business is correcting this document. |
| Files are shown | Quien tenga este enlace puede ver tu documento. No lo compartas. | Anyone with this link can see your document. Don't share it. |
| 429 | Demasiadas solicitudes. Espera un minuto. | Too many requests. Wait a minute. |
| 500 | Algo salió mal. Inténtalo más tarde. | Something went wrong. Try again later. |

The **files of an invalidated document** stay available, because N 11 and N 12 do not remove the right to
them. The message comes first, and the link texts say "invalidado" / "invalidated".

**No automatic refresh.** It disturbs screen readers. A waiting page has a "Check again" link to itself.

### 6. The adapter without the power to send

`authorityFor` refuses a document of the other environment. That is correct for sending, but a customer
can open an old document after the account changed. Add to `fiscal-environment.ts`:

```ts
/** The customer's copy of a stored document: reading, in the document's own environment. */
export async function customerCopy(adapter, account, row): Promise<FiscalAttachment[]>
```

It calls `adapter.attachments` with an account where `production` is that of the document, `secrets()`
rejects, and `session.get()` gives null. Thus an adapter cannot sign in or sign from a public request. It
returns nothing if the row has no signature or no stamp. `dte-sv` uses only the document. The comment of
`attachments` in `FiscalAdapter` says that it must work without secrets.

### 7. Privacy: each place where the link or the data can leak

The link is the key to the document. All answers of these routes, errors also, have these headers:

```
cache-control: no-store, no-transform
x-robots-tag: noindex, nofollow, noarchive
referrer-policy: no-referrer
x-content-type-options: nosniff
content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
cross-origin-resource-policy: same-origin
```

| Place | Answer |
|---|---|
| The page itself | Shows the business name, document type, state, and the receipt lines of the adapter (issuer, codes, stamp, date). No customer data, items or amounts. Personal data is only in the files. |
| Tala's own logs | The routes log the name and code of an error, never its message, the URL or the token. A database error can repeat the query. |
| Worker logs of Cloudflare | They record the URL, and [can be on by default](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) for a new Worker. Cloudflare redacts 32 hexadecimal digits, but calls this a heuristic. The README says how to turn off `invocation_logs`. |
| Zone logs and analytics of the operator | Tala cannot change them. The README names them. People who read them are operators, who can also read the database. |
| Scripts for analytics | None in the page. Cloudflare can add its beacon to HTML; `no-transform` prevents it and the CSP blocks it. |
| Referrer | `no-referrer`, and `rel="noopener noreferrer"` on the lookup link, which is the only link to a different host. |
| Browser cache | `no-store`. The address stays in the browser history and the files stay on the device. The page warns not to share the link. |
| Link previews | The `<title>` is "Documento tributario" or "Tax document". No description, picture or Open Graph data. A preview robot gets no personal data, and a visit changes nothing. |
| Search engines | `noindex` in the header and in the page. No `robots.txt` rule: it would hide the `noindex`. |
| Errors | The same 404 for unknown, canceled and malformed. Nothing of the request is repeated. |
| Other Tala outputs | The token is only in `documentPage` of a single order. `loadOrder` takes it out of the row, as it must not appear as its own field. |
| Staff | A staff member who can open an order can open the page. Staff already read and edit buyers' tax details for invoices at the register. |
| A receipt that is lost or photographed | The manager makes a new link. |
| A reissue for a different buyer | The link shows only the valid document. A replaced one is not available. |

**Limits:** `consumeRateLimit` with `documents:<ip>`, 60 in a minute, and `document-files:<ip>`, 30 in a
minute. Many phones can share one address, so the limits are not lower. They control cost. The length of
the token is the protection against guesses. Keys never contain the token.

**Delivery by link only:** the page sets no cookie and asks for no data. A second question, for example the
total of the sale, was rejected: N 11 wants easy access, and the amount is on the same receipt.

### 8. Two codes on one receipt

| | First code | Second code |
|---|---|---|
| Opens | The page of this change | Hacienda's lookup page |
| For | Getting the PDF and JSON | Checking that Hacienda has the document |
| Who needs it | Each customer who wants the document | A customer or accountant who wants to check |
| Caption (es) | Descarga tu documento (PDF y JSON) | Verifica en la autoridad tributaria |
| Caption (en) | Download your document (PDF and JSON) | Check it with the tax authority |
| Instruction | Escanea el código con tu teléfono. / Scan the code with your phone. | none |
| Size | 160 px; 144 px on narrow paper | 112 px |

- **Order:** first code, then the lines of the document, then the second code. The lines separate the
  codes, so a camera sees one at a time. They are never side by side.
- **Density:** the first address has about 81 characters (37 modules); Hacienda's has 120 (45 modules). On
  48 mm paper (181 px) a module of the second code is about 0.6 mm.
- The caption is above the code, and is its accessible name (`role="img"`, `aria-label`) through a new
  optional `label` of `QrCode`.
- **Why Hacienda's code stays:** it is on the receipt today, and it works when the page has no stamp yet.
  The PDF has it in all cases.
- **Language:** the register is in English only, but the customer reads the receipt. `FiscalAdapter` gets
  an optional `language` (`'es'` in `dte-sv`). The API returns `documentPage: { url, language }`, and the
  receipt shows that language first and English second. The texts are in
  `packages/contracts/src/i18n/document.ts`, for the API and the register. The page uses `?lang=`, then
  `Accept-Language`, then `language`, then English, and has a link to the other language.
- **Lines of `dte-sv`:** `receipt()` adds "Emisor", "NIT del emisor", "Modelo de facturación" and "Tipo de
  transmisión", with the words of the PDF. The email and the admin card get them too. An adapter must not
  put customer data in these lines; the interface says so.
- **The stamp:** at the time of the sale it is not there, because Tala sends the document in the
  background. The receipt says "Pendiente" and the page shows the stamp later. The owner decided this: see
  Decisions of the owner.

### 9. Data and release

Migration `0028_document_page.sql`: `ALTER TABLE "tala"."order" ADD COLUMN "document_token" TEXT` and a
unique index. No backfill. Old code ignores the column, so a rollback needs no step. The index locks the
orders table while it is made; that is short for the size of these shops. If BAD-65 or other work takes the
number 0028 first, use the next one.

`documentPage` on `Order` is nullable and always there, as `fiscal`. It is null when the order has no token
or the deployment has no adapter.

### 10. Return events later (BAD-65)

The link belongs to the sale, so a return event needs no new link and no migration. Later, the page adds a
section "Devoluciones" / "Refunds" below the invoice: the accepted documents of `adjustmentKinds` whose
`relatedId` is the shown invoice, each with a PDF and a JSON from the same `customerCopy`. BAD-65 already
plans `attachments` for `sv:18`. The address can be `{token}/{document id}/pdf`, checked against the order of
the token. Nothing is built now.

## Validation

All tests use the mock of Hacienda or an adapter in memory, made-up data, and certificates from
`makeTestCertificate`. Test titles start with the scenario identifier. Run `pnpm install` and `pnpm build`
first.

| Scenarios | Command |
|---|---|
| L1 to L5, N1 to N3, U1, U2, S1 to S9, F2, V1 to V8 (not the MCP part of V5), T1, T2 | `pnpm --filter @talajs/api exec vitest run test/document-page.test.ts -t "<id> "` |
| F1, R4, V1 with a real `03` | `pnpm --filter @talajs/dte-sv exec vitest run test/worker/document-page.test.ts -t "<id> "` |
| V5, MCP part | `pnpm --filter @talajs/mcp exec vitest run -t "V5 "` |
| R1, R2, R3 | `pnpm --filter @talajs/register exec vitest run test/receipt.test.tsx -t "<id> "` |
| All | `pnpm check`, and `openspec validate customer-document-page --strict` |

**By hand**, with the `run-tala-admin` skill, `DTE_MOCK=true`, `PUBLIC_ORIGIN` set to the local API, and
made-up data:

1. **T3:** open the link of an accepted sale in Chromium at 320 x 640. In the console,
   `document.documentElement.scrollWidth <= 320` is `true`. Press Tab through the page: each link has a
   visible outline, in the order of the page. Press Enter on the PDF link: the file downloads.
2. **Screen reader:** with VoiceOver or NVDA, read the page from the top. You hear the document type, the
   business, the state, and then links with the words "PDF" and "JSON". Spanish labels have a Spanish voice
   on the English page.
3. **R5, scan:** show the receipt at the register. Scan each code with an iPhone and an Android phone. The
   first opens the page (use a host that the phone can reach). The second shows an address of
   `admin.factura.gob.sv`; do not open it. Print the block at 58 mm if a printer is available.
4. **A1, admin:** on an order, press **New link** and confirm. The code changes, the old address shows "We
   can't find this document", and a staff member does not see the button.

### Faults that the validator must seed

Seed one fault, run the tests, and remove it. At least one named test must fail.

| Fault | Must fail |
|---|---|
| 1. Make the token from the order id, or with fewer digits | L1 |
| 2. Set the token outside the savepoint of an offline sale, or for a sale without an invoice | L2, L3 |
| 3. Return 404 when the business or the account is disabled | L4 |
| 4. Use the host of the request when `documents.url` is set | L5 |
| 5. Keep the old token valid after "New link" | N1 |
| 6. Permit "New link" for staff, or ignore the store of the manager | N3 |
| 7. Answer 410 for a canceled link, or 400 for a malformed token | U1 |
| 8. Look in the database before the format check | U2 |
| 9. Use `orderDocument` to choose the document | S6 |
| 10. Give the files when there is no stamp | S1, S2, F2 |
| 11. Show `lastError` on the page | S4 |
| 12. Show a voided invoice as ready | S5 |
| 13. Remove the test line | S8 |
| 14. Use `authorityFor` and not `customerCopy` | S9 |
| 15. Give the account with its secrets to `attachments` | S9 |
| 16. Leave the signature or the stamp out of the JSON | F1 |
| 17. Add the buyer or the total to the page | V1 |
| 18. Leave the headers out of the 404, 429, 500 or a file | V2 |
| 19. Log the error object or the URL | V4 |
| 20. Return the order row with `documentToken`, or add `documentPage` to the list | V5 |
| 21. Find the document without the order id | V6 |
| 22. Remove a limit | V8 |
| 23. Put the two codes side by side, or exchange them | R1, R2 |
| 24. Remove the NIT of the issuer from the receipt lines | R4 |
| 25. Make the token with `Math.random` | L1 |
| 26. Compare only the first 16 digits of the token | U1 |
| 27. Take the address for the limit from `x-forwarded-for` | V8 |
| 28. Show the name of the buyer on the page of an invalidated document | V1 |

The validation added faults 25 to 28. For fault 25, the test records what `crypto.getRandomValues` gives
and looks for the token in it.

### What a build VM needs

| Tool | Version |
|---|---|
| Linux | Ubuntu 24.04, as in CI |
| Node, pnpm | 24 (`.node-version`), 11.22.0 |
| Postgres | 17. The database name contains `test`; set `TALA_TEST_DATABASE_URL`. |
| anvil | Foundry `stable`. Only `pnpm check` needs it. |
| Chromium | Playwright 1.65.1: `pnpm --filter @talajs/register exec playwright install --with-deps chromium` |
| OpenSpec | 2.5.0 |

The VM needs the network only to install. It needs no secret.

## Risks / Trade-offs

- **A person with the link has the document.** That is the nature of rule 11. The length of the token, "New
  link" and the headers make the risk small, not zero.
- **The token is in the path.** A part after `#` does not go to the server or its logs, but it needs script,
  and the files would need script too. Rejected, because Cloudflare redacts the token and the page must work
  on each phone.
- **"New link" also stops the receipt of the right customer.** The dialog says so.
- **A host that changes breaks printed receipts.** The README says so.
- **Each file request makes the PDF again,** also for the JSON. This is the same work as for an email. The
  limit controls it.
- **BAD-63 could change before its merge.** It is merged now (`71b718d`). `authorityFor` and `stored`
  (`domain/fiscal-environment.ts`), `accountContext` (`domain/fiscal.ts`, private), the status `CLOSED`, and
  `0027_fiscal_environments.sql` as the last migration are as this plan says. Only the line number of
  `issueForOrder` was different.

## Decisions of the owner

1. **2026-12-31, the stamp on the receipt:** "yes, it can say pendiente". N annex I rule 4 lists the stamp in
   the data that the customer gets with the link. The receipt says "Pendiente" for the stamp at the sale, and
   the page behind the code shows the stamp later. The register does not wait for Hacienda.

There are no open questions.

## Follow-up (not in this change)

- Files of invalidation events, credit and debit notes, and return events on the page. N 11 (p. 23) also
  wants the delivery of invalidation and return events. `dte-sv` has no printed form for an invalidation.
- Sign a document when it goes into contingency, so that the page and the email can give the signed JSON
  without a stamp (N 11.2). Today the email gives it without a signature.
- The link in the receipt email. When the stamp is late, the email goes without files.
- The code on the customer display, and on the status page of an online order.
- The print station, with this block.
- An "invalidated" mark on the PDF.
- A public address for each shop.
- A record of the first download, as evidence of delivery.
