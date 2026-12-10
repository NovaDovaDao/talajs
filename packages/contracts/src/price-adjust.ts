import { divRoundHalfUp, safeMul } from './money.js'

/**
 * A price raised or lowered by a percentage or an amount, then rounded to a step (5 for prices
 * ending in .x0/.x5), half up. Never below zero. For bulk price changes.
 */
export function adjustPrice(
  priceMinor: number,
  change: { kind: 'PERCENT'; bps: number } | { kind: 'AMOUNT'; minor: number },
  roundToMinor = 1,
): number {
  const raw =
    change.kind === 'PERCENT'
      ? priceMinor + divRoundHalfUp(safeMul(priceMinor, change.bps), 10_000)
      : priceMinor + change.minor
  const step = Math.max(1, Math.trunc(roundToMinor))
  return Math.max(0, divRoundHalfUp(Math.max(0, raw), step) * step)
}
