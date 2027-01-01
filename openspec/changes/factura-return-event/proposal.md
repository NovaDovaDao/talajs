# Proposal: report a partial refund of a factura with a return event

Ticket: BAD-65. Builds after BAD-63 (`separate-tax-environments`).

## Why

When a business refunds part of a *factura*, Tala only adds a review item. Hacienda continues to see
the full sale. Hacienda has an event for this case, the *evento de retorno* (return event), but Tala
cannot make it.

The check of the code also found that Tala loses work after a refund:

- A refund before Hacienda accepts the factura has no effect on the tax document.
- When Hacienda does not answer during a full refund, Tala does not try the invalidation again.
- A rejected factura of an order with a partial refund cannot be sent again.

The return event depends on these points, so this change corrects them first.

## What Changes

The work has three parts. Each part is one pull request and leaves the product correct.

**Part 1: refunds are not lost (`@talajs/api`)**

- Tala keeps the tax work of a refund until it is done, for each type of invoice.
- A tax document shows the full sale. A later refund does not change its payments.

**Part 2: the return event**

- A partial refund of an accepted factura sends one return event (`sv:18`) for the refunded amount.
- A full refund after return events first invalidates those events, and then the factura.
- When Hacienda does not permit that order any more, one more return event reports the remainder.
- After the time limit, Tala sends nothing and adds a review item with the reason.
- A rejected return event can be sent again. The test progress page counts return events.
- Staff can download the customer's copy (PDF and signed JSON) from the order page.

**Part 3: the F-07 export, after the accountant answers**

- The export of consumer sales shows the reduced sale.

There is no migration.

## Capabilities

### New Capabilities

- `refund-tax-documents`: what Tala reports to the tax authority after a refund, in which order, and
  what it does when it cannot report it.

### Modified Capabilities

None.

## Impact

- **`@talajs/api`:** `domain/fiscal.ts`, `events/consumer.ts`, the download route, and optional
  additions to the `FiscalAdapter` interface. An adapter that does not use them continues to work.
- **`@talajs/contracts`:** one optional query value on the download route.
- **`@talajs/dte-sv`:** the event, its PDF, the mock of Hacienda, and the README.
- **`@talajs/admin`:** two buttons in the history of an order's tax documents.
- **No change:** the database, the register, the sale path and the MCP server.
- **Needs from BAD-63:** see design, "What this change needs from BAD-63".
