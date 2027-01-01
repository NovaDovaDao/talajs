# Tasks

Start after BAD-63 is merged. Write the test of each scenario before its code. Test titles start with
the identifier (`R1 …`). Each numbered part is one pull request.

## 1. Part 1: refunds are not lost

- [x] 1.1 Compare the merged BAD-63 code with "What this change needs from BAD-63" in the design. If a
  name or a rule differs, correct this plan first.
- [x] 1.2 Write `packages/api/test/fiscal-refunds.test.ts`: R1 to R8, with an adapter in memory. R5 uses
  a promise in `adapter.adjust` to hold the sweep inside its transaction; do not use a fixed wait.
- [x] 1.3 `saleOf`: subtract only refunds that are older than the first invoice of the order.
- [x] 1.4 `record`: one transaction; set the due time at acceptance of an invoice (decision 1).
- [x] 1.5 Replace `invalidateIfRefunded` with `settleRefunds`: lease, locks, partial and full steps for
  the kinds that exist now, and `refundId` in each review item.
- [x] 1.6 `events/consumer.ts`: set the due time outside the `catch`, then call `settleRefunds`.
- [x] 1.7 `sweepFiscal` and `sweepNow`: find due invoices in the environment of the account, also for
  accounts that send by hand.
- [x] 1.8 Add a review item when an invalidation is refused or cannot be built. Close an
  `other_environment` item when the work is done.
- [x] 1.8a `reissueDocument`: 409 when a note for a refund is live. Without it, 1.3 permits a reissue that
  leaves that note on an invalidated document. Before, such a reissue stopped with an error.
- [x] 1.9 `docs/design/dte.md`: the meaning of `next_attempt_at` on an accepted document. Changeset,
  **patch**, for users.
- [x] 1.9a Corrections after the validation: R9 (one request at a time during a reissue), R10 (the answer is lost),
  R11 (old items close), tests for the lease and for the replacement before a note, and the changeset.
- [x] 1.9b Corrections after the second validation: the conditions of the proof (R12), the next step in the
      review items (R8), the item on a reissued original (R11), and the text about a second request (R9).
- [x] 1.9c Corrections after the third validation: what an answer names in its own fields, one review item for
      each document (also for a pasted answer), and the text of an answer before it is stored.
- [ ] 1.10 `pnpm build`, `pnpm format`, `pnpm check`. The tests in `fiscal.test.ts` and `dte-sv.test.ts`
  pass without changes to their expectations.

## 2. Part 2: the return event

- [ ] 2.1 Copy `fe-eret-v1.json` from Hacienda's zip to `packages/dte-sv/test/schemas/`, and check its
  SHA-256 against the design.
- [ ] 2.2 Write `packages/dte-sv/test/unit/return-event.test.ts`: S1 to S5, with Ajv as in
  `documents.test.ts`. S1 and S2 use documents from `adapter.adjust`.
- [ ] 2.3 `packages/api/src/fiscal.ts`: the additions of decision 4, with comments.
- [ ] 2.4 `packages/dte-sv/src/documents.ts`: `returnEvent`, and the changes to `invalidationEvent` for an
  ER. Put the split of decision 5 in a pure function.
- [ ] 2.5 `packages/dte-sv/src/adapter.ts`: `sv:18`, `refunds`, `adjust`, `identity`, `invalidate`,
  `receipt`, `downloads`, and `{ kind: 'sv:18', label: 'Eventos de retorno', count: 5 }`.
- [ ] 2.6 `packages/dte-sv/src/mock.ts`: the rules listed in "Validation" of the design.
- [ ] 2.7 `packages/dte-sv/src/pdf.ts`: the layout of decision 9. For S5, inflate the content stream of the page
  with `node:zlib` and decode its text; no test reads PDF text yet.
- [ ] 2.8 Write `packages/dte-sv/test/worker/return-events.test.ts`: E1 to E19.
- [ ] 2.9 `settleRefunds`: limits, order of a full refund, remainder, and wait. Put `previous` in the guard
  of `authorityFor`.
- [ ] 2.10 `resendDocument` for return events. 409 for reissue and invalidate (decision 3). The 422 text of
  `adjust` for a factura.
- [ ] 2.11 `copy=customer` on the download route: contract, route and domain.
- [ ] 2.12 `voidedDocuments` leaves out the invalidation of an ER: B1.
- [ ] 2.13 Admin, `fiscal-card.tsx`: **Send again** on a rejected return event and **Customer copy** on an
  accepted one, for managers, in the history. Examine both with the `run-tala-admin` skill and
  `DTE_MOCK=true`. Keep the pictures out of the repository.
- [ ] 2.14 `packages/dte-sv/README.md`: correct the two statements about credit notes and partial refunds;
  describe the return event, the time limits, the customer's copy, and 5 return events in "Going live";
  say that annex 2 still shows the full sale.
- [ ] 2.15 `docs/design/dte.md` and a short entry in `docs/PLAN.md` §7. §8, for the owner: send the question
  to the accountant; send 5 return events and one invalidation of a return event in Hacienda's test
  environment before production; ask Hacienda about the limit.
- [ ] 2.16 Changeset, **minor**, for users, with the F-07 limit.
- [ ] 2.17 `pnpm build`, `pnpm format`, `pnpm check`, and
  `openspec validate factura-return-event --strict`.

## 3. Part 3: F-07 (only after the accountant answers)

- [ ] 3.1 Write the answer, its date and the expected rows for the example in decision 10 of the design. Do
  not write the name of the accountant or the business.
- [ ] 3.2 Write B2 in `packages/dte-sv/test/unit/books.test.ts` with those rows.
- [ ] 3.3 Change `consumerSales`, and `voidedDocuments` if the answer says so. If the answer moves a refund
  to a different month than its event, also change the dates that `runExport` reads.
- [ ] 3.4 README: remove the limit and describe the rule. Tick the item in `docs/PLAN.md` §8. Changeset,
  **minor**.
- [ ] 3.5 `pnpm build`, `pnpm format`, `pnpm check`.
