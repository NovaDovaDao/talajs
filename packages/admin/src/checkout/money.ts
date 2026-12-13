/**
 * Formats an amount for display, as `formatMoney` in @talajs/contracts does. It's repeated here
 * because importing contracts brings zod into the page, which phones would download for nothing.
 */
export function money(amountMinor: number, currency: string) {
  const digits =
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amountMinor / 10 ** digits)
}
