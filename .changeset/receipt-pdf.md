---
"@talajs/api": minor
"@talajs/dte-sv": minor
---

Tax documents with emailed receipts.

- **Emails can carry attachments** (`EmailMessage.attachments`; the Resend mailer sends them). Fiscal adapters may give files for a receipt (`attachments`); the queue consumer attaches them once the document is accepted or issued in contingency.
- **`@talajs/dte-sv`** attaches the *representación gráfica* (a one-page PDF with the QR code, control number, generation code and stamp, built in the Worker) and the DTE as JSON, signed and stamped. `representation()` is exported for printing elsewhere.
- The README documents business invoices at the register, notes, monthly reports and the test stage.
