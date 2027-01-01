# Spec Delta

## Purpose

Keep the tax documents of the test environment and of the production environment apart, so that a
test document never reaches the production system of a tax authority or a tax return.

Terms in this specification:

- **Environment:** test or production. An account is in one environment at a time.
- **Waiting document:** a document with the status `PENDING`, `MANUAL` or `CONTINGENCY`.
- **Straggler:** a waiting document whose environment is not the environment of the account.

## ADDED Requirements

### Requirement: Each document has one environment
Tala SHALL record the environment of each tax document and event when it creates the record, and
SHALL NOT change it afterwards. Code that creates a record without an environment SHALL NOT compile.
The API SHALL return the environment as `production` on each tax document.

#### Scenario: A1 The environment comes from the account
- **WHEN** a sale completes in test, the account changes to production, and a second sale completes
- **THEN** the first document has `production: false` and the second has `production: true`

#### Scenario: A2 The migration corrects old documents
- **WHEN** migration 0027 runs on a database where an `sv:` document contains `ambiente` `00` but its
  record says production, and a different one contains `01` but its record says test
- **THEN** the records say test and production respectively
- **AND** a record whose document contains no environment does not change

#### Scenario: A3 A record without an environment is refused
- **WHEN** a row is inserted in `tala.fiscal_document` without `production`
- **THEN** Postgres refuses the row

### Requirement: An export contains one environment
A tax export SHALL contain only documents and events of the current environment of the account.

#### Scenario: B1 One test and one production document
- **WHEN** a business has one accepted test document and one accepted production document in the same
  month, and its account is in production
- **THEN** each export of that month contains the production document and not the test document

#### Scenario: B2 Voided documents
- **WHEN** a business has one test invalidation and one production invalidation in the same month, and
  its account is in production
- **THEN** the export of voided documents contains only the production invalidation

#### Scenario: B3 The account is back in test
- **WHEN** the same business changes its account back to test
- **THEN** each export of that month contains only the test document

### Requirement: A document goes only to its own environment
Tala SHALL NOT send a document, or an event about a document, with an account that is in a different
environment. This applies to the first send, each retry, contingency reports, batches and batch
results, manual sending, and invalidation. A straggler SHALL keep its data and SHALL NOT stop the
documents of the current environment.

#### Scenario: C1 The queue finds a straggler
- **WHEN** the queue consumer processes the `order.completed` event of a test document that waits, and
  the account is in production
- **THEN** the authority receives no request for that document

#### Scenario: C2 The sweep finds stragglers
- **WHEN** the account is in test, and production documents exist in each waiting state (pending,
  contingency not reported, reported without a batch, in a batch), together with a pending test
  document and a test document in contingency
- **THEN** two sweeps send the test documents to the test environment
- **AND** the authority receives no request for the production documents, and their rows do not change

#### Scenario: C3 A change to a document of the other environment
- **WHEN** a manager calls resend, reissue, adjust, invalidate or result for a document whose
  environment is not the environment of the account
- **THEN** the API answers 409 `invalid_state` with a text that says what to do
- **AND** no document, event or number is created, and the authority receives no request

#### Scenario: C4 The manual download
- **WHEN** a manager downloads all documents to send by hand, and a straggler with the status `MANUAL`
  exists
- **THEN** the zip does not contain the straggler

#### Scenario: C5 Each call to the authority has the guard
- **WHEN** each document function of the guarded authority object gets a document of the other
  environment
- **THEN** it throws the 409 error and does not call the adapter

#### Scenario: C6 The mock checks the environment
- **WHEN** a document, batch, contingency event or invalidation with `ambiente` `00` is sent to the
  production address of the mock, or `01` to the test address
- **THEN** the mock rejects it and does not stamp it

### Requirement: The change to production closes waiting test documents
When an account changes from test to production, Tala SHALL close each waiting test document in the
same transaction. A closed document SHALL have the status `CLOSED`, keep its content, number,
signature and last answer, and never change its status again. Tala SHALL resolve the open review items
of test documents. Production documents SHALL never have the status `CLOSED`.

#### Scenario: D1 The number is shown before the change
- **WHEN** a business in test has one pending document, one document to send by hand, one document in
  contingency and one accepted document
- **THEN** `GET /fiscal` returns `waitingTestDocuments: 3`
- **AND** the admin dialog shows that number when the owner selects production

#### Scenario: D2 The change closes them
- **WHEN** the owner changes that account to production
- **THEN** the answer contains `closedTestDocuments: 3`, the three documents are `CLOSED`, and the
  accepted document stays `ACCEPTED`
- **AND** the audit log entry `fiscal_account.updated` contains the number 3
- **AND** the documents stay in the list and on their orders, with the same content

#### Scenario: D3 The change also starts automatic sending
- **WHEN** one request changes the account from test to production and from manual to automatic
- **THEN** the manual test documents are `CLOSED` and not `PENDING`

#### Scenario: D4 The review queue
- **WHEN** a rejected test document has an open review item and the account changes to production
- **THEN** the document stays `REJECTED` and the review item is `RESOLVED`

#### Scenario: D5 Accounts that changed before this release
- **WHEN** an account is already in production and waiting test documents exist, in each of the three
  waiting states
- **THEN** the next sweep closes them and sends none of them

#### Scenario: D6 The database protects production documents
- **WHEN** a statement sets a production document to `CLOSED`
- **THEN** Postgres refuses it

### Requirement: Work at the same time as the change is safe
The change of environment SHALL wait for each open transaction that creates or changes a tax
document, and those transactions SHALL use the environment that is current when they get the lock.

#### Scenario: E1 A sale is open during the change
- **WHEN** a sale has issued its test document but has not committed, and the owner changes the
  account to production
- **THEN** the change waits for the sale, and then closes its document

#### Scenario: E2 A send is open during the change
- **WHEN** a test document is on its way to the test environment during the change, and the authority
  then answers "accepted", "rejected" or not at all
- **THEN** the document stays `CLOSED` in the three cases

#### Scenario: E3 Two changes at the same time
- **WHEN** two requests change the account to production at the same time
- **THEN** the sum of their `closedTestDocuments` is the number of waiting test documents

#### Scenario: E4 A test sign-in ends after the change
- **WHEN** a sign-in to the test environment ends after the change to production
- **THEN** Tala does not store its session on the production account

### Requirement: A change back to test keeps production documents safe
Tala SHALL refuse the change from production to test while production documents wait. Tala SHALL keep
the environment of an account when the settings do not contain `production`.

#### Scenario: F1 Production documents wait
- **WHEN** a production document has one of the three waiting states and the owner changes the account
  to test
- **THEN** the API answers 409 `invalid_state` with the number of documents, and no setting changes

#### Scenario: F2 No production documents wait
- **WHEN** no production document waits and the owner sends `production: false`
- **THEN** the account is in test, and the documents that were `CLOSED` stay `CLOSED`

#### Scenario: F3 The request does not contain the environment
- **WHEN** the owner changes `transmission` on a production account and the request has no
  `production` value
- **THEN** the account stays in production

#### Scenario: F4 A full or partial refund of a production sale
- **WHEN** the account is in test and a sale with an accepted production document is refunded
- **THEN** the document does not change, the authority receives no request, and one open review item
  tells the owner to change back to production

#### Scenario: F5 A refund of a test sale
- **WHEN** the account is in production and a sale with an accepted test document is refunded
- **THEN** the document does not change, the authority receives no request, and no review item is
  created

### Requirement: A replaced production document that is still valid is not forgotten
When an account changes to test, Tala SHALL make one open review item for each production document that
has the status `ACCEPTED` and a replacement that was accepted at some time. The number of statements
SHALL NOT increase with the number of documents. If the reissue then fails, its answer SHALL contain
the text of the item. Tala SHALL close the item only when the authority accepts the invalidation of
the original.

#### Scenario: F6 The change occurs between the two steps
- **WHEN** the authority accepted the replacement, by automatic sending or with a result recorded by
  hand, and the account changes to test before the invalidation starts
- **THEN** the API answers 409 `invalid_state` with the text of the review item, and the authority
  receives no invalidation
- **AND** one review item is open for the original
- **AND** a second try and two sweeps create no item, document or number

#### Scenario: F7 The change occurs during or after the second step
- **WHEN** the account changes to test while the invalidation is on its way
- **THEN** one review item is open, and it closes if the authority accepts the invalidation
- **AND** if the authority refuses it or does not answer, or if the invalidation was only signed to
  send it by hand, the item stays open and the answer contains its text
- **AND** the change also makes the item when the original was already valid without need, for example
  because its replacement was accepted after a contingency

#### Scenario: F8 The original is invalidated in production
- **WHEN** the account changes to production again and a person invalidates the original
- **THEN** the item closes when the authority accepts the invalidation, or when a person records that
  result, and other items of the document stay open
- **AND** before that, more changes of the environment and a sweep do not close the item and do not
  make a second one
- **AND** the sales export contains the sale one time, and not two times as before
- **AND** the admin shows the action "Invalidate" for the original in the history of the order

#### Scenario: F9 Nothing is left to do
- **WHEN** the account changes to test after a complete reissue or after a credit note, or the change
  is refused
- **THEN** no review item is created

#### Scenario: F13 Many originals
- **WHEN** the account changes to test with 3 and with 50 such originals
- **THEN** the change uses the same number of statements, and each original has one open item
- **AND** a later change, or two changes at the same time, make no second item

### Requirement: The review item says only what Tala knows
The item SHALL say that Tala has no confirmation that the original was invalidated, and tell the
person to examine it at the authority first. It SHALL give the steps for an original that is valid and
for one that is already invalidated. It SHALL name the newest valid replacement in the chain, or the
newest one if none is valid.

#### Scenario: F12 The replacement was replaced too
- **WHEN** B replaced A and A is not invalidated, C replaced B, and the account changes to test
- **THEN** one review item is open for A, and it names C
- **AND** if no replacement in the chain is valid, the item names the newest one and says that it was
  invalidated later
- **AND** an original whose replacements were never accepted gets no item

### Requirement: An invalidation by hand names the accepted replacement
When a person invalidates a document that has an accepted replacement in the same environment, Tala
SHALL send the reason `error` and name that replacement, as the second step of a reissue does. If
there is more than one, Tala SHALL name the newest. For a document without such a replacement, Tala
SHALL send the reason `rescinded` and name no replacement.

#### Scenario: F10 The document has an accepted replacement
- **WHEN** the replacement is accepted, the original is still valid, and a person invalidates the
  original
- **THEN** the authority receives the reason `error` and the identity of the replacement, the same as
  from the second step of a reissue. For El Salvador, this is `tipoAnulacion` 1 and the code of the
  replacement in `codigoGeneracionR`
- **AND** the replacement stays valid
- **AND** with two accepted replacements, the authority receives the identity of the newest

#### Scenario: F11 The document has no accepted replacement in its environment
- **WHEN** a person invalidates a document that has no replacement, a replacement that is not
  accepted, a replacement in the other environment, or only a credit note
- **THEN** the authority receives the reason `rescinded` and no replacement. For El Salvador, this is
  `tipoAnulacion` 2 and `codigoGeneracionR` null

### Requirement: Each environment has its own numbers
Test documents SHALL NOT take or change a production number. In each environment, Tala SHALL NOT use a
number two times, and production numbers that exist SHALL NOT change.

#### Scenario: G1 A new business
- **WHEN** a business issues three invoices in test, one in production, one in test, and one in
  production
- **THEN** the test numbers are 1, 2, 3 and 4, and the production numbers are 1 and 2

#### Scenario: G2 A business that only tested before this release
- **WHEN** the old shared counter is 7 and no production document exists
- **THEN** the next test number is 8, the first production number is 1, and the next test number after
  a change back to test is 9

#### Scenario: G3 A business that is in production before this release
- **WHEN** the old shared counter is 7 and a production document exists
- **THEN** the next production number is 8, and after a change back to test the next test number is 9

#### Scenario: G4 Sales at the same time
- **WHEN** six sales complete at the same time in each environment
- **THEN** each environment has six different numbers
