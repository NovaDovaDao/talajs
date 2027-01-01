---
"@talajs/api": patch
---
Tax documents now always follow a refund.

- **A refund made before the tax authority accepted the invoice** is no longer forgotten. Once the invoice is accepted, the next `sweepFiscal` invalidates it (full refund) or issues its credit note (partial refund).
- **If the authority doesn't answer during a full refund,** `sweepFiscal` tries the invalidation again every 10 minutes. If the authority refuses it, a review item says why.
- **After a partial refund, a rejected invoice can be sent again and an accepted one reissued.** The document shows the full sale; before, it stopped with "Payments don't add up to the total". An invoice that already has a credit note for a refund can't be reissued until you invalidate that note.
- **A refund never gets two credit notes,** even when two workers process it at the same moment.
- **Partial refunds that need a person** get one review item each.
- **Production sales refunded while the account is in test** are corrected by the next sweep after you change back to production, and their review items close.

Keep `sweepFiscal` in your Cron Trigger: it does the work that couldn't be done right after the refund.
