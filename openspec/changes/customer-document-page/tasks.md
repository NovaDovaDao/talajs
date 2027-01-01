# Tasks

Build on BAD-63. Write the test of each scenario before its code. Test titles start with the identifier
(`L1 …`).

## 1. Base

- [ ] 1.1 Compare the names in design, "Risks", with the merged code of BAD-63: `authorityFor`, `stored`,
  `accountContext`, `CLOSED`, and the last migration number.

## 2. Database and contracts

- [ ] 2.1 In `schema.prisma`, add `documentToken String? @unique @map("document_token")` to `Order`, with a
  comment. Generate `packages/db/migrations/0028_document_page.sql` with `migration:diff`.
- [ ] 2.2 In `packages/contracts/src/api/orders.ts`, add
  `documentPage: z.object({ url: z.url(), language: z.string() }).nullable()` to `Order` only, not to
  `OrderHeader`. Add `order.document_link_replaced` to the audit actions in `tenancy.ts`.
- [ ] 2.3 Write `packages/contracts/src/i18n/document.ts`: the texts of design decisions 5 and 8 in `es` and
  `en`, with one type, so that a missing text does not compile. Export it.
- [ ] 2.4 Add `documentPage` to `packages/register/test/fake-data.ts`.

## 3. API: the link

- [ ] 3.1 Add `newDocumentToken()` to `lib/secrets.ts` (decision 1).
- [ ] 3.2 Set the token in `issueForOrder`, in the transaction, only where it is null.
- [ ] 3.3 Add the option `documents.url` and `documentBase` in the tenant context, as `checkoutBase`
  (decision 4).
- [ ] 3.4 Add the optional `language` to `FiscalAdapter`. Update the comments of `attachments` (no secrets)
  and `receipt` (no customer data).
- [ ] 3.5 In `loadOrder`, return `documentPage` and take `documentToken` out of the result.
- [ ] 3.6 Add `POST …/orders/{id}/document-link` (decision 3), with the audit entry and the store check.

## 4. API: the page

- [ ] 4.1 Add `customerCopy` to `domain/fiscal-environment.ts` (decision 6).
- [ ] 4.2 Write `domain/document-page.ts`: find the order by token, choose the invoice (decision 5), and give
  a file. After the token is found, use the `TenantDb` of that business.
- [ ] 4.3 Move `escapeHtml` to `lib/html.ts` and remove its three copies. Write `domain/document-page-html.ts`: a pure function, one
  column, system fonts, visible focus, contrast of at least 4.5 to 1, light and dark.
- [ ] 4.4 Write `routes/documents.ts`: format check, limit, find, headers on each answer, and its own error
  page (decisions 4 and 7). Register it in `app.ts` before the authentication.
- [ ] 4.5 Write `packages/api/test/document-page.test.ts` and the V5 test in `packages/mcp`.

## 5. `@talajs/dte-sv`

- [ ] 5.1 Set `language: 'es'`. Add the four receipt lines (decision 8), with the words of `pdf.ts`.
- [ ] 5.2 Write `packages/dte-sv/test/worker/document-page.test.ts`: F1, R4, V1.

## 6. Register and admin

- [ ] 6.1 Add the optional `label` to `QrCode`. Without it, nothing changes.
- [ ] 6.2 Change the tax part of `ReceiptSheet` (decision 8). Write `packages/register/test/receipt.test.tsx`:
  R1, R2, R3.
- [ ] 6.3 On the order page, add a "Customer's page" part to the tax card: the code, **Copy link**, and **New
  link** for managers with a dialog: "The old link stops working, also on the customer's receipt. Give the
  customer the new one." Show it also when each invoice is voided. For a sale without a link, the button is
  **Create link** and needs no dialog.
- [ ] 6.4 Do the four checks by hand in design, "Validation". Keep pictures out of the repository.

## 7. Example, documents and release

- [ ] 7.1 Set `documents.url` in `examples/worker/src/index.ts`.
- [ ] 7.2 `packages/api/README.md`: the page, the option, and what the operator must do: one permanent HTTPS
  host, outside Cloudflare Access, and `invocation_logs`.
- [ ] 7.3 `packages/dte-sv/README.md` and `docs/design/dte.md`: how a customer without an email gets the
  files, and the two codes. `docs/PLAN.md` §7: a short entry. §8: run `tala-db migrate` (0028), set
  `documents.url`, and examine the log settings.
- [ ] 7.4 A changeset, **minor**, for users: run `tala-db migrate` before the deploy, the new page, the new
  receipt lines, and the note for operators with their own adapter.
- [ ] 7.5 `pnpm build`, `pnpm format`, `pnpm check`, and
  `openspec validate customer-document-page --strict`.
