---
"@talajs/api": patch
"@talajs/dte-sv": patch
---
Tala now corrects the tax document after a refund, or a review item asks a person to do it. A partial refund of a *factura* always needs a person: Tala can't send its return event yet.

- **A refund made before the tax authority accepted the invoice** is no longer forgotten. Once the invoice is accepted, Tala invalidates it (full refund) or issues its credit note (partial refund).
- **If the authority doesn't answer during a full refund,** Tala tries again about every 10 minutes. If the authority refuses, a review item gives the reason and the next step.
- **After a partial refund, you can send a rejected invoice again or reissue an accepted one.** The document shows the full sale. Before, it stopped with "Payments don't add up to the total". If the invoice already has a credit note for a refund, invalidate that note first.
- **A refund never gets two credit notes.**
- **Two people, or a person and Tala, don't invalidate the same document at the same time.** If Tala is already working on it, **Invalidate** asks you to wait two minutes.
- **If you reissue an invoice while its sale is refunded in full,** the reissue can show an error that tells you to look up the original. This happens when the authority refuses the first request because the new invoice was just invalidated. Tala asks again by itself a few minutes later, and both invoices end up invalidated. Any review item about it closes then.
- **If the authority's answer to an invalidation was lost,** Tala asks again. When the authority clearly answers that this document is already invalidated, Tala marks it as invalidated, without a stamp. When the answer isn't clear, Tala leaves the document as valid, and a review item tells you how to check it. This is also so for an answer that you paste, and the item closes when the document is invalidated.
- **A partial refund that needs a person** gets its own review item. It closes when the rest of the sale is refunded and the document is invalidated.
- **If you refund a production sale while your account is in test,** Tala corrects its document after you change back to production, and closes the review item.

**After you upgrade, check two things:**

- **Refunds that an earlier version missed.** Tala can't find them. Look for orders that are refunded in full and whose tax document is still accepted, and choose **Invalidate** on each one.
- **Old review items.** Items from before the upgrade can stay open, even when their document is already invalidated. Check the document, then close the item yourself.

**For developers:** keep the scheduled `sweepFiscal` running. It does the tax work that couldn't be done right after a refund.
