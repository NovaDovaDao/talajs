---
"@talajs/api": minor
"@talajs/admin": minor
"@talajs/dte-sv": minor
---

Monthly F-07 sales books for El Salvador.

- **`@talajs/dte-sv` exports** (`GET /fiscal/exports/{id}?month=YYYY-MM`), in the layout of Hacienda's *Manual de usuario para carga de archivo de los anexos de la declaración F-07* (v14): no header, `;`, CRLF, Windows-1252.
  - `ventas-contribuyentes` (annex 1): one line per tax-credit invoice, the buyer's NRC, control number and generation code without dashes, the stamp as series.
  - `ventas-consumidor-final` (annex 2): one line per day of invoices, with the first and last generation codes.
  - `documentos-anulados`: the month's invalidated documents (detail type `D`).
  Invalidated documents stay out of annexes 1 and 2. The Renta codes (columns R/S and U/V) come from new account settings (default 1, gravada; 3, actividades comerciales).
- Fiscal exports receive the account and may return bytes (`FiscalExport.run(documents, month, account)`).
- The admin downloads exports as files, keeping their encoding.
