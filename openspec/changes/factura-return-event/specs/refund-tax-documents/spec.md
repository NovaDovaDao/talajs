# Spec Delta

## Purpose

Make sure that the tax authority sees the correct sale after each refund, also when the authority does
not answer, refuses, or the time limit is over.

Terms in this specification:

- **Factura:** a consumer invoice (`sv:01`). **Return event:** Hacienda's *evento de retorno* (`sv:18`).
- **Live event:** a return event that is not rejected, invalidated or closed.
- **Refund:** a successful refund after the sale completed.
- **Sweep:** `POST /fiscal/sweep`, or `sweepFiscal`, after the due time.

## ADDED Requirements

### Requirement: The tax work of a refund is never lost
Tala SHALL keep the tax work of a refund until the authority has the result or a review item tells a
person what to do. This applies to each invoice kind.

#### Scenario: R1 Full refund before acceptance
- **WHEN** an order is refunded in full while its invoice waits, and the authority then accepts the
  invoice
- **THEN** the next sweep invalidates the invoice one time

#### Scenario: R2 Acceptance from a batch or by hand
- **WHEN** the invoice of a refunded order is accepted through a contingency batch, or through
  `POST …/result`
- **THEN** the next sweep does the work of the refund

#### Scenario: R3 The authority does not answer
- **WHEN** the authority does not answer during a full refund, and answers later
- **THEN** the invoice stays `ACCEPTED` until a later sweep invalidates it
- **AND** exactly one invalidation is accepted

#### Scenario: R4 The database fails in the consumer
- **WHEN** the consumer cannot record that the refund work is due
- **THEN** the `refund.succeeded` event stays unprocessed and its message is tried again

#### Scenario: R5 The same refund is processed two times at the same time
- **WHEN** a sweep creates the adjustment of a partial refund, and the consumer gets the event of that
  refund before the transaction of the sweep ends
- **THEN** exactly one adjustment document exists for the refund

#### Scenario: R8 The authority refuses the invalidation
- **WHEN** the authority refuses the invalidation of an invoice that never had a return event
- **THEN** one open review item contains the reason and what the person does next, and the sweep does not
  send it again
- **AND** this is also so when a person pasted the refusal, and when the answer is very long or has
  characters that the database refuses

#### Scenario: R9 A full refund during a reissue
- **WHEN** an order is refunded in full while its invoice is reissued
- **THEN** the original and its replacement are both invalidated one time, and no review item stays open
- **AND** Tala starts no request for a document while a different request for it is on its way and its lease
  is valid
- **AND** if the authority refuses the request of the reissue, because the refund invalidated the
  replacement at that moment, the person gets error 422 and the next sweep asks again without the
  replacement

#### Scenario: R10 The answer to an invalidation is lost
- **WHEN** the authority invalidates the document, its answer does not arrive, and it refuses the next
  request because the document is already invalidated
- **THEN** the document is `VOIDED`, if the answer proves that it is about that document

#### Scenario: R12 The refusal is not proof
- **WHEN** the authority says that a document is already invalidated, and its answer is not for this event or
  this environment, names a different document or the replacement, gives a different reason, or is not
  complete
- **OR** it accepts an invalidation, and its answer names a different event, document or environment
- **THEN** the document stays `ACCEPTED`, also when a person pasted the answer
- **AND** one open review item says what occurred and what the person does next. It closes when the document
  is invalidated

#### Scenario: R11 A review item that is not true now
- **WHEN** a sale has an open `partial_refund` item and the rest of it is then refunded
- **THEN** the item closes when the document is invalidated
- **AND** if the invoice was reissued between the two refunds, the item on the original also closes

### Requirement: An invoice shows the full sale
Tala SHALL build each invoice from the payments of the completed sale. A later refund SHALL NOT change
the payments on an invoice.

#### Scenario: R6 Resend and reissue after a partial refund
- **WHEN** an order with a partial refund has a rejected invoice that is sent again, or an accepted
  invoice without live events that is reissued
- **THEN** the new document has the full total, and its payments add up to that total
- **AND** after acceptance, the refund gets its adjustment on the new document

#### Scenario: R7 A refund before the sale completed
- **WHEN** a payment is refunded and paid again with a different method before the order completes
- **THEN** the invoice shows only the second payment, and no adjustment is created

### Requirement: A partial refund sends a return event
For each partial refund of an accepted factura, Tala SHALL send one return event for the refunded amount.
The sum of the live events SHALL NOT be more than the factura.

#### Scenario: E1 One partial refund
- **WHEN** $3.39 of an accepted factura of $11.30 is refunded
- **THEN** Hacienda accepts one return event with `totalPagar` 3.39 that names the factura
- **AND** the factura stays `ACCEPTED`, and there is no review item

#### Scenario: E2 More than one partial refund
- **WHEN** an accepted factura of $11.30 is refunded by $3.39 and then by $2.26
- **THEN** there are two accepted events with a sum of 5.65
- **AND** the API refuses a third refund of $5.66

#### Scenario: E3 The event is delivered again
- **WHEN** the same `refund.succeeded` message is processed three times, and a sweep runs
- **THEN** there is one return event for the refund

#### Scenario: E4 Refund before acceptance
- **WHEN** part of an order is refunded while its factura waits, and Hacienda then accepts the factura
- **THEN** the next sweep sends one return event

#### Scenario: E5 The text of the event
- **WHEN** one refund names lines and a different one does not
- **THEN** the first event contains the names of the lines, the second contains the general text, and
  neither contains the reason of the refund

#### Scenario: S1 Hacienda's schema
- **WHEN** events are built for a taxed, an exempt and a mixed factura, with and without a customer, in
  normal and in contingency form, and with a remainder
- **THEN** each one is valid against `fe-eret-v1.json`

#### Scenario: S2 Rounding
- **WHEN** a factura with taxed $10.01 and exempt $0.99 is refunded in eleven events of $1.00
- **THEN** no event has a negative amount, the taxed amounts add up to 10.01, and the exempt amounts to
  0.99
- **AND** the same is true for random totals and random refunds

#### Scenario: S3 More than the factura
- **WHEN** the adapter gets a request that, with the live events, is more than the factura
- **THEN** it throws a `FiscalError` and builds no event

### Requirement: A full refund follows Hacienda's order
After a full refund, Tala SHALL invalidate each live return event before it invalidates the factura. When
this order is not possible any more, Tala SHALL report the remainder with one return event.

#### Scenario: E6 Full refund after two return events
- **WHEN** an order with two accepted return events is refunded in full
- **THEN** Hacienda gets the invalidation of the first event, of the second event, and then of the
  factura, and accepts the three
- **AND** the invalidation of an event has type 18, no control number and no replacement code

#### Scenario: E7 The date of the invalidation
- **WHEN** a return event is invalidated on a later day
- **THEN** `fecEmi` of the invalidation is `fecEmi` of the return event

#### Scenario: E8 The event is too old to be invalidated
- **WHEN** the rest of an order is refunded after the limit for its return event, but inside the limit for
  the factura
- **THEN** nothing is invalidated, and one more return event brings the sum to the total of the factura

#### Scenario: E9 Hacienda refuses an invalidation
- **WHEN** Hacienda refuses the invalidation of a return event, or of the factura after its events were
  invalidated
- **THEN** one return event for the total minus the live events is accepted

#### Scenario: E10 An event has no final answer
- **WHEN** the rest of an order is refunded while its return event waits
- **THEN** no invalidation is sent until the event is accepted or rejected
- **AND** after acceptance the order of E6 applies; after rejection only the factura is invalidated

#### Scenario: E16 By hand
- **WHEN** a manager invalidates or reissues a factura that has a live return event
- **THEN** the API answers 409 and says what to do, and no document is created

### Requirement: Time limits
Tala SHALL NOT create a return event or an invalidation after its limit. It SHALL add a review item with
the reason.

#### Scenario: E11 Refund after three months
- **WHEN** part of an order is refunded more than 3 calendar months after the date of its factura
- **THEN** no event is created, and one review item names the order, the refund and the limit
- **AND** later sweeps add no second item

#### Scenario: S4 The limits
- **WHEN** the limits are calculated for a factura of 30 November 2026 and for a return event stamped on
  31 March 2027
- **THEN** they are the ends of 28 February 2027 and of 14 April 2027 in El Salvador

### Requirement: A return event that fails can be corrected
A return event SHALL use the same retry, contingency and manual sending as a sale document.

#### Scenario: E12 Rejected, then sent again
- **WHEN** Hacienda rejects a return event and a manager sends it again
- **THEN** the second request has the same generation code and amount, and the present date
- **AND** after acceptance the review item is resolved, and there is still one event for the refund

#### Scenario: E13 Hacienda is down
- **WHEN** Hacienda is down during a partial refund and is then available
- **THEN** the contingency event lists the return event as type 18, and the batch sends it with
  `tipoModelo` 2 and `tipoOperacion` 2

#### Scenario: E18 Sent by hand
- **WHEN** the account sends by hand and an order with an accepted return event is refunded in full
- **THEN** one signed invalidation waits at a time, in the order of E6, and the next one is created by the
  sweep after the result of the first is recorded

### Requirement: Return events stay in the environment of their factura
Each return event, its invalidation and its contingency report SHALL have the environment of the factura.

#### Scenario: E14 The account changes its environment
- **WHEN** an accepted production factura is refunded in part while the account is in test, and the
  account then changes back to production
- **THEN** nothing is sent in test, and the next sweep sends one event with `ambiente` `01` to the
  production address

### Requirement: Staff and customers can see return events
Tala SHALL count return events on the test progress page and SHALL give staff the customer's copy of an
accepted event.

#### Scenario: E15 Test progress
- **WHEN** two return events are accepted in test and one of them is then invalidated
- **THEN** `GET /fiscal` shows 2 of 5 for `sv:18` in `testProgress`

#### Scenario: E19 The customer's copy
- **WHEN** a manager downloads an accepted return event with `copy=customer`
- **THEN** the zip contains a PDF, and a JSON with the event, its signature and its stamp

#### Scenario: S5 The printed form
- **WHEN** the PDF of a return event is made
- **THEN** it does not fail without a control number, and its text contains the title, the code of the
  factura and the refunded total

### Requirement: Work from an older release is not repeated
Tala SHALL NOT send a return event for a refund that already has a review item from an older release.

#### Scenario: E17 An old partial refund
- **WHEN** an order has a partial refund with a `partial_refund` item of an older release, open or closed,
  and part of it is refunded again
- **THEN** there is one return event, and it is for the new refund only

### Requirement: The F-07 export shows the reduced sale
The F-07 export SHALL show return events as the accountant confirmed. Until then it SHALL NOT change.

#### Scenario: B1 Before the answer
- **WHEN** a month contains a factura, a return event and the invalidation of a return event
- **THEN** annex 2 shows the full factura, and the voided documents file does not contain the event

#### Scenario: B2 After the answer
- **WHEN** the example of the accountant's question is exported for March and for April
- **THEN** the rows are the expected rows in decision 10 of the design
