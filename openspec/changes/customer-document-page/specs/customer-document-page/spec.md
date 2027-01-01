# Spec Delta

## Purpose

Let a customer who gave no contact data get the files of the tax document, and let nobody else get
them.

Terms in this specification:

- **Link:** the address of the page of one sale. Its last part is the **token**.
- **Invoice:** a tax document that stands for a sale. Events and notes are not invoices.
- **Files:** the PDF, and the JSON with the signature (`firmaElectronica`) and stamp (`selloRecibido`).

## ADDED Requirements

### Requirement: Each sale with an invoice has a private link
Tala SHALL make a token from 16 random bytes of a cryptographic source, written as 32 hexadecimal
digits, in the transaction that creates the invoice of a sale. The API SHALL return the link as
`documentPage` on the order. The link SHALL work without sign-in and SHALL have no end date.

#### Scenario: L1 A sale gets a link
- **WHEN** two sales complete in a business that issues tax documents
- **THEN** each order has a `documentPage.url` that ends with 32 hexadecimal digits, and they differ
- **AND** the digits are not those of the order id or of the generation code
- **AND** a request for each address without credentials answers 200

#### Scenario: L2 No tax documents
- **WHEN** a sale completes in a business without a tax account
- **THEN** `documentPage` is null and the order has no token

#### Scenario: L3 Offline sale
- **WHEN** a register sends a sale that it completed offline
- **THEN** the order has a link
- **AND** when the invoice cannot be made, the sale is kept and `documentPage` is null

#### Scenario: L4 The link does not end
- **WHEN** the sale is 11 years old, the tax account is disabled, and the business is disabled
- **THEN** the page answers 200 and gives the files

#### Scenario: L5 The address is configured
- **WHEN** the deployment sets `documents.url` and the order is read through a different host
- **THEN** `documentPage.url` starts with the configured address

### Requirement: A manager can replace a link
A manager SHALL be able to replace the link of a sale that has an invoice. The old link SHALL stop at
once. The audit log SHALL record the action without the token.

#### Scenario: N1 Replace a link
- **WHEN** a manager asks for a new link
- **THEN** the old link answers as an unknown link, and the new link answers 200
- **AND** the audit log has one `order.document_link_replaced` entry that contains neither token

#### Scenario: N2 A sale without a link
- **WHEN** a manager asks for a new link for a sale that has an invoice and no token
- **THEN** the order gets a link that works

#### Scenario: N3 Refused
- **WHEN** a staff member, a manager who has access only to a different store, or a manager of a
  different business asks for a new link, or the sale has no invoice
- **THEN** the answers are 403, 403, 404 and 409, and the link does not change

### Requirement: An unknown link tells nothing
A link that never existed, a canceled link and a malformed token SHALL get the same answer: status 404
with the same headers and the same body. A malformed token SHALL cause no database query.

#### Scenario: U1 Same answer
- **WHEN** a client requests an unknown token, a canceled token, a token of 31 digits, and the PDF of
  an unknown token, in the same language
- **THEN** the four answers have the same status, headers and body

#### Scenario: U2 No query
- **WHEN** a client requests a malformed token
- **THEN** the database client is not used

### Requirement: The page shows the state of the document
The page SHALL show one invoice: the newest accepted one; if there is none, the newest one that is not
voided; if there is none, the newest voided one. It SHALL show its state in words. It SHALL give the
files only when the invoice has a signature and a stamp.

#### Scenario: S1 Waiting for the stamp
- **WHEN** the invoice is `PENDING` or `MANUAL`
- **THEN** the page says that the stamp is not there yet and to open the link again later, and has no
  file link

#### Scenario: S2 Authority does not answer
- **WHEN** the invoice is `CONTINGENCY`
- **THEN** the page says that the authority does not answer at this time, and has no file link

#### Scenario: S3 Accepted
- **WHEN** the invoice is `ACCEPTED`
- **THEN** the page says that the document is ready and has a link for the PDF and one for the JSON

#### Scenario: S4 Rejected
- **WHEN** the invoice is `REJECTED` and there is no accepted one
- **THEN** the page says that the business must correct it, has no file link, and does not contain the
  reasons of the authority

#### Scenario: S5 Invalidated
- **WHEN** each invoice of the sale is `VOIDED`
- **THEN** the page says that the document is invalidated and must not be used for taxes
- **AND** the files of the newest one are available below this message if it has a stamp

#### Scenario: S6 Replaced by a reissue
- **WHEN** an accepted invoice is reissued and the replacement is not accepted yet
- **THEN** the same link shows the original with its files, and says that a correction is in progress
- **AND** after the replacement is accepted, the same link shows only the replacement and says that it
  replaces an earlier document

#### Scenario: S7 Closed test document
- **WHEN** the invoice is `CLOSED`
- **THEN** the page says that it was a test and is closed, and has no file link

#### Scenario: S8 Test document
- **WHEN** the invoice has `production: false`, in each state
- **THEN** the page says that it is a test document without legal value

#### Scenario: S9 The account is in the other environment
- **WHEN** an accepted production invoice is opened while the account is in test, or the reverse
- **THEN** the page gives its files
- **AND** the adapter gets an account with the environment of the document and without secrets

### Requirement: The files are complete
The JSON file SHALL contain the stored document, its signature and its stamp without changes. The PDF
SHALL be the printed form of the same document.

#### Scenario: F1 Files of an accepted invoice
- **WHEN** a client downloads both files of an accepted `dte-sv` invoice
- **THEN** the JSON equals the stored document plus `firmaElectronica` and `selloRecibido` as stored
- **AND** the PDF starts with `%PDF-`, and both are attachments named with the generation code

#### Scenario: F2 No files to give
- **WHEN** a client requests a file of an invoice without a stamp, or the adapter gives no files
- **THEN** the answer is the answer of an unknown link

### Requirement: The page protects personal data
The page SHALL NOT contain the name, taxpayer number, address, email or phone of the customer, the
items, or the amounts. Each answer below the public address SHALL have the headers of design decision
7. The page SHALL contain no script and load nothing from a different host. Tala SHALL NOT write a token
to a log, an event, an audit entry, a list, an export or an MCP answer.

#### Scenario: V1 Smallest quantity of data
- **WHEN** a client opens the page of a *comprobante de crédito fiscal*
- **THEN** the HTML contains none of the buyer's data, the item names or the total

#### Scenario: V2 Headers
- **WHEN** a client gets the page, each file, a 404, a 429 and a 500
- **THEN** each answer has the headers of design decision 7

#### Scenario: V3 No other host
- **WHEN** the HTML of each state is examined
- **THEN** it has no `script`, `iframe`, `form`, `img` or external style
- **AND** the only address of a different host is the lookup link of the authority, with
  `rel="noopener noreferrer"`

#### Scenario: V4 Errors
- **WHEN** the database fails with an error whose message contains the token
- **THEN** the answer is an HTML page with status 500 that does not contain the token or the error
- **AND** no console output contains the token

#### Scenario: V5 The token stays in one place
- **WHEN** the orders list, its CSV, the list of tax documents, the domain events of the sale, the audit
  log and the MCP tool `get_order` are read
- **THEN** none of them contains the token

#### Scenario: V6 Only this customer's document
- **WHEN** two sales of one business and one sale of a different business have links
- **THEN** each link gives only the generation code and files of its own sale

#### Scenario: V7 A visit changes nothing
- **WHEN** a client opens the page and both files
- **THEN** the order, its tax documents, the events and the audit log do not change

#### Scenario: V8 Traffic limit
- **WHEN** one address makes more than 60 page requests or more than 30 file requests in one minute
- **THEN** the next answer is 429 with `retry-after`, as an HTML page

### Requirement: Each customer can use the page
The page SHALL be in Spanish and English, and usable with a keyboard, with a screen reader and at a
width of 320 px.

#### Scenario: T1 Language
- **WHEN** a client sends `?lang=en`, then only `Accept-Language: es-SV`, then no language with the
  `dte-sv` adapter
- **THEN** the page is in English, Spanish and Spanish, and `<html lang>` agrees

#### Scenario: T2 Structure
- **WHEN** the HTML of each state is examined
- **THEN** it has one `main`, one `h1`, a `viewport` that permits zoom, and the state as text
- **AND** each file link says the type of file, and official Spanish labels have `lang="es"`

#### Scenario: T3 Small screen and keyboard
- **WHEN** a person opens the page at 320 px and uses only the Tab and Enter keys
- **THEN** there is no horizontal scroll, and each link gets a visible focus and works

### Requirement: The receipt shows the two codes apart
The register receipt SHALL show the code of the page first and larger, and the code of the authority
second. Each code SHALL have a caption that says its use, in the language of the document and in
English. The receipt SHALL show the issuer, its NIT, the model and type of transmission, the date and
time, the generation code and the stamp or its state.

#### Scenario: R1 Two codes
- **WHEN** the receipt of an order with `documentPage` is shown
- **THEN** the first code contains `documentPage.url` and the second contains `fiscal.qrUrl`
- **AND** each one has its caption as its accessible name

#### Scenario: R2 Narrow paper
- **WHEN** the block is shown in a width of 181 px (the 48 mm that a 58 mm printer can print)
- **THEN** nothing is wider than the block, the codes are one below the other with at least 24 px
  between them, and they are at least 144 px and 112 px wide

#### Scenario: R3 No link
- **WHEN** the order has no `documentPage`
- **THEN** the receipt shows only the code of the authority

#### Scenario: R4 Data that Hacienda requires
- **WHEN** `dte-sv` gives the receipt lines of an invoice
- **THEN** they contain the issuer name, its NIT, the model, the type of transmission, the date and
  time, the generation code, and the stamp or "Pendiente"
