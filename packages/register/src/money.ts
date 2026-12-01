import { formatMoney, minorUnitDigits } from '@talajs/contracts'

export const money = (minor: number, currency: string) => formatMoney(minor, currency)

/** A price change on a modifier: "+$0.75", "−$0.50", or nothing for zero. */
export const delta = (minor: number, currency: string) =>
  minor === 0 ? '' : `${minor > 0 ? '+' : '−'}${money(Math.abs(minor), currency)}`

/** "4.50" → 450 for USD. Null for anything that isn't an amount. */
export function parseMoney(text: string, currency: string): number | null {
  const digits = minorUnitDigits(currency)
  const clean = text.replace(/[^\d.]/g, '')
  if (!clean || !/^\d*(\.\d*)?$/.test(clean)) return null
  const [whole = '0', frac = ''] = clean.split('.')
  if (frac.length > digits) return null
  return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0') || 0)
}

export const toMoneyInput = (minor: number, currency: string) => {
  const digits = minorUnitDigits(currency)
  return (minor / 10 ** digits).toFixed(digits)
}

/** Notes a customer is likely to hand over for `due`: the exact amount, then round amounts. */
export function cashSuggestions(due: number, currency: string): number[] {
  const unit = 10 ** minorUnitDigits(currency)
  const steps = [1, 5, 10, 20, 50, 100].map((n) => n * unit)
  const out = new Set<number>([due])
  for (const step of steps) {
    const up = Math.ceil(due / step) * step
    if (up > due) out.add(up)
    if (out.size >= 4) break
  }
  return [...out].slice(0, 4)
}
