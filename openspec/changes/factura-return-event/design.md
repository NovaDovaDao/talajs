# Design: return event for a factura

Line numbers are those of commit `4bf75b0`. "FE" is a factura. "ER" is a return event.

## Context

### Claims in the ticket

| Claim | Result |
|---|---|
| A partial refund of a factura goes to the review queue | **Correct.** `invalidateIfRefunded` (`packages/api/src/domain/fiscal.ts:1252`) calls `adjust`; `dte-sv` refuses each kind other than `sv:03`. |
| Reissue cannot repair it | **Correct.** `saleOf` subtracts refunds from the payments but not from the lines, and `payments()` in `packages/dte-sv/src/documents.ts` stops. A resend of a rejected factura stops for the same reason. |
| Return event (rule 13.3), or new document and invalidation (13.1) | **Correct.** |
| Both have a limit of 3 months | **Correct for a factura.** The limit to invalidate a return event is much shorter (decision 6). |
| Tala has no return event; the schema is `fe-eret-v1.json` | **Correct.** |

### Faults that the ticket does not contain

1. `invalidateIfRefunded` looks only for an `ACCEPTED` document. A refund before that is lost.
2. `events/consumer.ts:125` catches each error and marks the event as processed. When Hacienda does
   not answer, or refuses, the invalidation of a full refund is lost without a review item.
3. The check for an existing note is a count outside the transaction. Two workers can make two notes.

### Sources

Page: <https://factura.gob.sv/informacion-tecnica-y-funcional/>. Read on 2026-12-31.

| Name below | Document | Address |
|---|---|---|
| **S** | Official JSON schemas, file `v1/fe-eret-v1.json`, SHA-256 `b845e98ca8acaa4e5829acdc36cb046d97ec87e71c823252895bdf907fdafb35` | <https://factura.gob.sv/?wpdmdl=4399> |
| **N** | *Normativa de Cumplimiento de los DTE*, version 2.0, 25 May 2026 | <https://factura.gob.sv/?wpdmdl=4728> |
| **MF** | *Manual Funcional del Sistema de Transmisión*, version 2.0 | <https://factura.gob.sv/?wpdmdl=4726> |
| **MT** | *Manual Técnico para la Integración*, version 2 | <https://factura.gob.sv/?wpdmdl=4388> |
| **L** | *Lineamiento para el registro de los DTE en los Libros de IVA* | <https://factura.gob.sv/?wpdmdl=4391> |

Rules that this design uses:

- An ER applies to an accepted FE, for returned goods or refunds (N 13.3). An FE can have many ERs;
  their sum is not more than the FE (MF X, p. 26 to 28).
- An ER never invalidates its FE, also when it has the full value. A cancelled operation is
  invalidated. An ER can itself be invalidated (N 13.3.2.2).
- An FE that has an accepted ER cannot be invalidated until the ER is invalidated (N annex, field 44
  rule 4; MF p. 14 note 3).
- The issuer gives the customer the JSON of the event and its printed form (N 13.3.1).
- The minimum number of test transmissions is 5 (MF XXIV, p. 76).

## Goals / Non-Goals

**Goals:** the seven "done when" points of BAD-65, and no lost refund.

**Non-Goals:** a return event without a refund, return events for export invoices, a change to credit
notes, and a second method (new document, then invalidation).

## Decisions

### 1. The refund work stays on the invoice until it is done

`next_attempt_at` of an `ACCEPTED` document is always null today. It now means "refund work is due".
The index on `(tenant_id, status, next_attempt_at)` exists, so there is no migration.

- **The refund event:** the consumer sets `next_attempt_at = now` on the newest invoice of the order
  if it is `ACCEPTED`. This step is not inside the `catch`; if it fails, the queue tries again.
- **Acceptance:** `record` sets the same value in the transaction that writes `ACCEPTED`, when
  `order.refunded_minor > 0`. It updates the document first and reads the order second. The row lock
  then makes sure that one of the two sides sees the other.
- **Work:** `settleRefunds(ctx, orderId)` replaces `invalidateIfRefunded`. It takes the lease in the
  same way as `claim`, does the steps below, and then sets null. It sets null only if the value is
  still its own lease, so a refund that arrives in the meantime is not lost.
- **Full refund while a different worker has the lease:** the consumer sets the due time to just after
  that lease and does not start. Thus two workers do not ask for the same invalidation.
- **One request at a time for each document:** the full refund, the reissue and a person take the same
  lease under the lock before they ask (`holdDocument`), and a worker checks that the lease is still its
  own. A reissue that finds the original held sets the due time to just after that lease and answers 200.
  The sweep then invalidates a replaced original, with reason 1, if the other worker did not.
- **A second request is possible after a refusal.** The lease is for one document, but the request of a
  reissue names two. A full refund can invalidate the replacement while the reissue asks for the
  original. Hacienda then refuses the request, and the person gets error 422, which tells them to look up
  the original. A review item says the same. The next sweep asks again without the replacement; this
  succeeds, and the item closes. In tests of this race it occurred in 7 to 15 of 200 rounds. The end
  state was correct in each round: each document was invalidated one time, and no review item stayed
  open. A lock for both documents is not added for this.
- **A document that becomes `VOIDED`** makes the refunds due on the other valid invoice of the order, if
  there is one. Without this, a full refund that invalidates the replacement first loses the original.
- **Not finished** (no answer, or a document that waits): due again after 10 minutes.
- **Order of locks:** the account, then the order if the transaction changes it, then the documents of
  the order, by id.
- **Callers:** the consumer, immediately after the first step, and `sweepFiscal` and `sweepNow`. An
  error in this call is logged; the sweep continues the work.

"Newest invoice" means the newest document of an invoice kind that is not `VOIDED` or `CLOSED`. If it
is not `ACCEPTED`, the refund waits for it. This includes a replacement that is on its way. A `REJECTED`
invoice counts only when the order has no other: without this, a rejected replacement would hide the
original, which is still valid, and its refund would be lost. Thus `record` also sets the due time on
the original when a replacement is rejected.

**The answer to an invalidation is lost.** Hacienda then refuses the next request with code 15,
"[campo] DOCUMENTO SE ENCUENTRA INVALIDADO" (MT 4.2, p. 22). Code 15 alone is not proof: an incorrect
`VOIDED` hides a valid document, and no person looks at it. All these conditions are necessary:

| Condition | If not |
|---|---|
| `estado` is `RECHAZADO`, without a stamp, with code 15 | Not clear |
| `codigoGeneracion` of the answer is the code of this event | Not clear |
| `descripcionMsg` and each observation have only the text of the manual. Before it, only the name of a field of the document is permitted (`codigoGeneracion`, `numeroControl` or `selloRecibido`, with or without `documento.`). | Not clear: for example a document code, `codigoGeneracionR`, or a different reason |
| `ambiente` and `documento.codigoGeneracion`, if the answer has them, are those of this event | Not clear |
| If the event names a replacement: one text has the name of a field of the document | Not clear: it can be about the replacement |

An accepted answer is also not clear if it has an `ambiente`, a `documento.codigoGeneracion` or a
`codigoGeneracion` of something else. Without these fields it is accepted as before.

An answer without code 15 and without this text is an ordinary refusal. The same function
(`alreadyInvalidated`) reads an answer that a person pastes.

- **With proof:** the document is `VOIDED`. The event is `ACCEPTED` without a stamp, so that the
  document is one time in the voided documents of the F-07. If the first answer arrives later, the event
  with the stamp replaces it.
- **One item for each document:** the item of a refusal is on the document, also for a pasted answer. Thus it
  closes when the document is invalidated, and there is no second one while it is open.
- **Text of the authority:** `storableAnswer` replaces NUL and half surrogate pairs, and limits a message to
  1,000 characters, before the answer is stored. Without this, the database refuses the answer and its item.
- **Without proof:** the document stays `ACCEPTED`. One review item says what occurred and the next step, for
  a refund, a reissue and a person. It is written in the transaction that records the answer.
- **No status query:** MT 4.3.1 (p. 23 and 24) gives `consultadte` only the states of the reception and
  the stamp of the DTE. It does not describe an invalidated document or the stamp of an invalidation. Thus
  it cannot prove the state and cannot give the stamp.

Rejected: a new table, or a new column with a unique index. They need a migration and give no more
safety than the row lock.

### 2. A document shows the full sale

`saleOf` subtracts only the refunds that are older than the first invoice of the order. The time of a
refund is the time of its success (`updated_at`), because a card refund can start before the sale
completes and succeed after it. Older refunds are corrections before the sale completed. Later refunds have their own document. Thus resend and reissue
work after a partial refund. A replacement gets its own return events, because its events are found by
`related_id`.

### 3. Steps of `settleRefunds`

In one transaction: lock the account (`lockAccount`, `share`), compare the environment, lock the
invoice row (`FOR UPDATE`), and read its refunds and events. Then:

**The sale is refunded in part.** For each refund after the sale, oldest first:

1. Skip it if an event or note with `meta.refundId` exists, in any status. This is the rule "one
   event for one refund". The row lock makes it safe for two workers.
2. Skip it if a review item already covers it: the item has this `refundId`, or it is an item of an
   older release without `refundId` that is newer than the refund. A person could have done that
   refund in Hacienda's own system.
3. If the time limit is over, add a review item with the `refundId` (decision 6).
4. If not, create the event. Send it after the transaction, as for each other document.

**The sale is refunded in full:**

1. If an event for the invoice has no final answer, wait. An invalidation to send by hand also counts.
2. If no event is live, invalidate the invoice.
3. If events are live, invalidate them one at a time, oldest first, and then the invoice. The oldest
   has the earliest limit, so a refusal comes before something changes.
4. **Remainder:** if the limit of one of them is over, or Hacienda refuses an invalidation, and the
   invoice has or had an event: send one return event for the total minus the live events. N 13.3.2.2
   permits it. The sale is then zero in each case. Its `refundId` is the newest refund without an
   event. When it exists, the work is done.
5. If Hacienda refuses the invalidation of an invoice that never had an event, add a review item.

"Live" means an adjustment that is not `REJECTED`, `VOIDED` or `CLOSED`. A rejected event has no effect
at Hacienda, so it does not stop step 2.

Each step reads the stored documents, so the work can stop and continue at each point. Steps 1, 3 and 4
of a full refund apply only to kinds in `refunds.kinds` (decision 4). A *comprobante* keeps its present
behavior.

**By hand:** `POST …/invalidate` and `POST …/reissue` on an invoice with a live return event answer
409: "This document has return events. Invalidate them first, or refund the rest of the order."
`POST …/invalidate` on the event itself works. Tala then does not make a new event for that refund.

### 4. Adapter interface (all optional)

```ts
interface FiscalAdapter {
  /** Invoice kinds whose refunds are reported with events that must be invalidated before them. */
  refunds?: {
    kinds: readonly string[]
    /** The last moment for the action on an accepted document. Pure: no network. */
    deadline(document: StoredDocument, action: 'adjust' | 'invalidate'): Date
  }
}
interface AdjustmentRequest {
  /** Names of the refunded lines, when the refund has them. */
  items?: string[]
  /** Live adjustments of the same document, oldest first. */
  previous?: StoredDocument[]
}
// `adjust` also receives `identity?: { externalId: string }` in `ctx`, to build a rejected event again.
```

`dte-sv` adds `sv:18` ("Evento de retorno") to `adjustmentKinds`. Thus sending, contingency, manual
sending, history and test counts work with the code that exists. `adjustable` stays `['sv:03']`, so the
dialog for credit and debit notes does not appear on a factura, and `POST …/adjust` on a factura stays
422: "Refund part of the order instead; Tala then sends the return event."

### 5. Amount to lines and tax

A refund has an amount and sometimes lines. The amount decides; the lines only give the text. A refund
of a line can be less than its price, so its price cannot be used.

- **Lines:** at most two, one taxed and one exempt, each with quantity 1, and `precioUni` with IVA.
- **Split, in cents:** `T` and `E` are the taxed and exempt totals of the FE. `t` and `e` are the same
  in `previous`. `a` is this refund. The taxed part is `round((t + e + a) × T / (T + E)) − t`, held
  between `max(0, a − (E − e))` and `min(a, T − t)`. The rest is exempt.
- **Why cumulative:** each part stays inside the FE, and the last event closes both parts to zero. A
  split of each refund on its own can exceed one part by a cent. A test of this rule with 3.2 million
  random events, some invalidated, found no error.
- **IVA:** `ivaItem = round8(ventaGravada / 1.13 × 0.13)`, and 0 for the exempt line; `totalIva` is the
  sum with 2 decimals (N annex, field 83). Hacienda's formula applies to each event. Thus the IVA of
  all events can differ from the IVA of the FE by some cents. The sales amounts do not differ.
- **Limit:** if `a` is more than `T + E − t − e`, the adapter throws. `createRefund` already refuses a
  refund that is more than the payment.
- **Text:** "Devolución parcial: Latte, Croissant" with lines, and "Reembolso parcial de la operación"
  without. The reason of the refund is internal and is not sent.

### 6. Time limits

| Action | Rule used | Source |
|---|---|---|
| ER for an FE; invalidation of an FE | End of the day, in El Salvador, 3 calendar months after `fecEmi` of the FE | N 13.3 and MF count from the stamp; N annex field 9 rule 5 and MF p. 27 count from the FE date. The FE date is never later, so it satisfies both. |
| Invalidation of an ER | End of the 10th day from Monday to Friday of the month after its stamp | N 13.1 table 6 row 4; N annex field 9 rule 8; MF p. 11 |

- When the day does not exist in the month, use the last day (30 November gives 28 February).
- The second rule ignores public holidays. Thus the limit of Tala can be earlier than the real limit,
  but not later.
- **Conflict:** N annex field 47 rule 4 (p. 127) gives 4 calendar days for the ER. Three texts give the
  longer limit, so Tala uses it. If Hacienda applies 4 days, it refuses the invalidation and the
  remainder rule (decision 3) gives the correct result.

### 7. Content of the event

Each field is from **S** and the annex of **N** (p. 125 to 134). An example with these values passes
**S** in normal and in contingency form.

- `identificacion`: `version` 1, **`tipoEvento` "18"**. There is no `tipoDte` and no `numeroControl`; the
  schema refuses them. Thus `number` is null and `nextInSequence` is not called.
- `documentoRelacionado`: one entry for the FE.
- `emisor`: as in the FE, with the establishment codes in its `meta`. No phone and no email.
- `documento` (customer): copied from `receptor` of the FE; null when that is null. `codPais` and
  `nombrePais` are null. Tala never asks a customer for data because of a refund.
- `tributos`, `codTributo`, `ventaTercero`, `compraTercero`, `apendice`: null. `compra`, `seguro`,
  `flete`, `psv`, `noGravado`, `ivaRete`, `reteRenta`, `totalNoOnerosas`, `saldoFavor`: 0.

`identity()` in `packages/dte-sv/src/adapter.ts` returns `tipoEvento` as the type when `tipoDte` is not
there. Transmit, contingency report, invalidation, downloads, receipt lines and PDF use it.

**Invalidation of an ER:** `tipoDte` "18", `numeroControl` null, `codigoGeneracionR` null, and **`fecEmi`
of the invalidation equals `fecEmi` of the ER** (N annex, field 9 rule 4; MF p. 11). `horEmi` is the
present time. The customer's data comes from `documento` of the ER.

### 8. Sending, contingency, rejection

- **Address:** `/fesv/recepciondte` with `tipoDte: "18"`. **This is an assumption.** MT does not name an
  address for the ER. The type is used in one place, the client, so a correction is small. The five
  test transmissions in Hacienda's test environment (an owner task) prove it before production.
- **No answer:** the ER goes into contingency as a sale does. The contingency event lists it as type
  18 (N annex, field 35; MF p. 18). It is then sent in the batch.
- **Retries:** the generation code of a stored event does not change, and the client asks for the status
  before it sends again. So a retry cannot make a second event.
- **Rejected:** the review item that exists for each document. **Send again** builds the event again
  from the same FE, amount and generation code, with the present date, and checks the limit again. To
  do this, `adjustRow` stores `amountMinor` and `items` in `meta`. Credit notes keep their 409.

### 9. What the customer receives

Hacienda wants the customer to get the JSON and the printed form. Part 2 gives staff both files:
**Customer copy** in the history of the order downloads the PDF and the signed JSON with the stamp
(`GET …/download?copy=customer`, from `adapter.attachments`). Staff print them or send them.

Tala sends no email for a refund today. An automatic email needs its own template, its own "sent" mark
and a decision about invalidations. It is in the follow-up list.

The PDF has the title "EVENTO DE RETORNO", no control number, the code and date of the FE, and "Total
devuelto" instead of "Total a pagar".

### 10. F-07: separate and last

No official text that was found says how an ER appears in the F-07. **L** does not name it. The manual
for the F-07 files was not available. Until the accountant answers:

- Annex 2 does not change. It shows the full sale, as today. The README and the release note say so.
- The export of voided documents leaves out the invalidation of an ER, because no rule for type 18 is
  known.

**Question for the accountant (ready to send):**

> Hello. Our software will soon send Hacienda an "evento de retorno" (type 18) when we refund part of a
> factura. We need to know how to show it in the F-07, annex 2 (sales to consumers, one row for each
> day).
>
> Example, amounts with IVA:
>
> - 5 March: two facturas of $11.30. The row for 5 March is $22.60 today.
> - 10 March: we refund $3.39 of the first factura and send a return event.
> - 4 April: we refund $2.26 of the second factura and send a return event.
>
> 1. For the 10 March refund, is the row for 5 March $19.21? Or does it stay $22.60, with the $3.39
>    subtracted on 10 March?
> 2. For the 4 April refund, do we correct the March return, or subtract $2.26 in April?
> 3. If we subtract on the day of the refund and that day has fewer sales than refunds, what do we
>    write?
> 4. If we later invalidate a return event, do we list it in the annex of voided documents? If yes,
>    with which document type, and what do we write for the control number?
> 5. Do the sales book and the annex use the same rule?

Part 3 starts when the answer is in this section, with the expected rows for this example.

## What this change needs from BAD-63

- `lockAccount`, `sameEnvironment` and `inEnvironment`, with the account as the first lock.
- `authorityFor(…).adjust` and `.invalidate`. This change passes `previous` to `adjust`, so the guard
  must also check each document in it. Part 2 adds that.
- `production` of each new event comes from the FE, and `ambiente` from the FE document.
- Results are written with the expected status. `record` gets one more step (decision 1).
- `CLOSED`, which is never live.
- Scenarios F4 and F5 of BAD-63 keep their results. Additional: the work of a production document
  continues after the change back.

**Result of the comparison (task 1.1), with the merged code `71b718d`:** all names are correct. Two
points are different:

- The tests of F4 and F5 compare the full row, `next_attempt_at` included. Thus a refund in the other
  environment does not write the due time on the document. For a production document, the open
  `other_environment` item keeps the work. `PUT /fiscal` with production as its result sets the due time
  for these documents, in its transaction. For a test document nothing is necessary (F5). Work that was
  due before the change keeps its due time, and the sweep skips it until the change back.
- `originalInvalidated` is the one place that sets `VOIDED`. It also clears the due time, and closes the
  items `other_environment`, `invalidation_rejected` and `invalidation_failed`.

## Validation

All tests use the mock of Hacienda or an adapter in memory, with certificates from
`makeTestCertificate`. Test titles start with the scenario identifier.

| Scenarios | Command |
|---|---|
| R1 to R12 | `pnpm --filter @talajs/api exec vitest run test/fiscal-refunds.test.ts -t "<id> "` |
| E1 to E19 | `pnpm --filter @talajs/dte-sv exec vitest run test/worker/return-events.test.ts -t "<id> "` |
| S1 to S5 | `pnpm --filter @talajs/dte-sv exec vitest run test/unit/return-event.test.ts -t "<id> "` |
| B1, B2 | `pnpm --filter @talajs/dte-sv exec vitest run test/unit/books.test.ts -t "<id> "` |
| All | `pnpm check`, and `openspec validate factura-return-event --strict` |

The mock learns Hacienda's rules, so that a wrong order fails in a test. It rejects: an ER for an FE
that it does not know or that is invalidated; an ER that makes the sum exceed the FE; the invalidation
of an FE with an active ER; the invalidation of an ER with a different `fecEmi`, or with a
`numeroControl` or `codigoGeneracionR`. A new option lets a test refuse an invalidation (R8, E9).

### Faults that the validator must seed

Seed one fault, run the tests, and remove it. At least one named test must fail.

| Fault | Must fail |
|---|---|
| 1. `record` does not set the due time at acceptance | R1, R2 |
| 2. Set the due time to null when Hacienda does not answer | R3 |
| 3. Put the first step of the consumer inside the `catch` | R4 |
| 4. Remove `FOR UPDATE` on the invoice row | R5 |
| 5. `saleOf` subtracts all refunds again | R6 |
| 6. `saleOf` subtracts no refunds | R7 |
| 7. Do not add a review item when an invalidation is refused | R8 |
| 8. Split each refund without `previous` | S2 |
| 9. Remove the limit in the adapter | S3 |
| 10. Write `tipoDte` or `numeroControl` in the event | S1 |
| 11. Invalidate the FE before the ER | E6 |
| 12. Use the present date in the invalidation of an ER | E7 |
| 13. Write a control number in the invalidation of an ER | E6 |
| 14. Remove the remainder rule | E8, E9 |
| 15. Do not wait for an event without a final answer | E10 |
| 16. Remove the time limits | E8, E11 |
| 17. Resend makes a new generation code | E12 |
| 18. Leave adjustments out of contingency | E13 |
| 19. Remove the comparison of the environment from `settleRefunds` and from the guard | E14 |
| 20. Remove the `sv:18` row from `testRequirements` | E15 |
| 21. Remove the 409 on reissue and invalidate | E16 |
| 22. Ignore review items of an older release | E17 |
| 23. Put the invalidation of an ER in the voided documents file | B1 |
| 24. Clear the due time without a check of the lease | R3 |
| 25. Do not check for a replacement before a note | R6 |
| 26. Start work that a different worker holds | R3 |
| 27. Do not take the lease before an invalidation | R9 |
| 28. Do not make the refunds due on the other invoice of the order | R9 |
| 29. Ignore that the document is already invalidated | R10 |
| 30. Treat an answer that is not clear as proof | R12 |
| 31. Do not close the old `partial_refund` item | R11 |
| 32. Do not check, before a request, that the lease is still its own | R3 |
| 33. A reissue that finds the original held does not set the due time | R9 |
| 34. Ignore an invalidation that waits to be sent by hand | R9 |
| 35. Count a refusal that names the replacement as a refusal of the refund | R9 |
| 36. Keep the lease after a request that failed | R9 |
| 37. Remove one condition of the proof | `already-invalidated.test.ts` |
| 38. Do not use the rule for pasted answers | `already-invalidated.test.ts`, R10 |
| 39. Do not add the review item for an answer that is not clear | R12 |
| 40. Remove the next step from a review item | R8, R12 |
| 41. Close the `partial_refund` item only on the document that is invalidated now | R11 |
| 42. Keep NUL, half surrogate pairs or the full length of an answer | R8 |
| 43. Put the item of a pasted refusal on the event | R8, R12 |
| 44. Let an older, closed item hide a later refusal | R8 |
| 45. Let an open item with a different reason hide the item for an unclear answer | R12 |
| 46. Do not compare what an accepted answer names | `already-invalidated.test.ts`, R12 |

### What a build VM needs

| Tool | Version |
|---|---|
| Linux | Ubuntu 24.04, as in CI |
| Node, pnpm | 24 (`.node-version`), 11.22.0 |
| Postgres | 17, as in CI. The database name contains `test`; set `TALA_TEST_DATABASE_URL`. |
| anvil | Foundry `stable`. Only `pnpm check` needs it (`@talajs/usdc`). |
| Chromium | Playwright 1.65.1: `pnpm --filter @talajs/register exec playwright install --with-deps chromium`. Only `pnpm check` and the admin check need it. |
| OpenSpec | 2.5.0 |

The VM needs the network only to install. It needs no secret. Run `pnpm install` and `pnpm build` first.

## Risks / Trade-offs

- **The address for the ER is not documented.** See decision 8. A wrong address gives a rejection and
  a review item, or a document that stays in contingency. No factura changes.
- **Ten-minute steps.** With events to invalidate, a full refund can need more than one sweep.
- **A refund without lines has a general text.** N 13.3.1 wants the returned goods identified. Staff can
  select the lines in the refund.
- **Old partial refunds stay with their review items.** If a person did nothing at Hacienda, **Reissue**
  within 3 months gives a full factura and then the return event.
- **The F-07 shows too much until part 3.** This is the same as today.

## Open questions

1. **Accountant:** the F-07 question above. It blocks part 3 only.
2. **Hacienda:** is `/fesv/recepciondte` with type 18 correct? The test environment answers it. It blocks
   production use, not the build.
3. **Hacienda:** is the limit to invalidate an ER the 10th business day, or 4 days? It blocks nothing.
4. **Owner:** is a download of the customer's copy sufficient for now, or must part 2 also send an
   email? This plan uses the download.

## Follow-up (not in this change)

- Email to the customer with the return event or the invalidation.
- *Comprobantes*: a full refund after credit notes must first invalidate the notes (MF p. 14).
- N annex, field 9 rule 4, for the date in the invalidation of other documents: compare each type.
- **A credit note that Hacienda refuses:** **Send again** answers 409 with an incorrect reason ("The
  document type changed"). A new note by hand works, but the review item of the refused note stays open.
- In the test environment of Hacienda (owner): read the answer of `consultadte` for an invalidated
  document, and the `[campo]` text of code 15. If the query gives a state or a stamp, use it.
- The date of an event without a stamp is the date of the second request. If the lost answer was in the
  month before, the F-07 shows the document in the wrong month.
- Send again for rejected credit and debit notes, and their counts (50 and 25) on the progress page.
- Show the time limits on the order page.
