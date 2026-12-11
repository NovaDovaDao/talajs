import type { Overview } from '@talajs/contracts'

type Hour = Overview['hours'][number]

/** Short weekday names, Sunday first (matches Postgres `dow`). */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

const hourFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' })
/** 7 → "7 AM" (or "07" in 24-hour locales). */
export const hourLabel = (hour: number) => hourFormat.format(new Date(Date.UTC(2000, 0, 1, hour)))

const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
/** "2026-12-11" → "Dec 11". */
export const dayLabel = (date: string) => dayFormat.format(new Date(`${date}T12:00:00Z`))

/**
 * Drops the quiet hours before the first and after the last hour with any sales (today or
 * typical), keeping `pad` hours either side so the shape doesn't start mid-climb.
 */
export function trimHours<T extends Hour>(hours: T[], pad = 1): T[] {
  const busy = (h: Hour) => h.salesMinor > 0 || (h.typicalMinor ?? 0) > 0
  const first = hours.findIndex(busy)
  if (first === -1) return []
  const last = hours.length - 1 - [...hours].reverse().findIndex(busy)
  return hours.slice(Math.max(0, first - pad), Math.min(hours.length, last + pad + 1))
}

/** Where "now" falls in the business day's hours, in the store's time zone. */
export function currentHourIndex(hours: Hour[], timezone: string, now = new Date()) {
  const hour =
    Number(
      new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone })
        .formatToParts(now)
        .find((p) => p.type === 'hour')?.value,
    ) % 24
  return hours.findIndex((h) => h.hour === hour)
}

/** Whole-percent change, or null when there's nothing to compare with. */
export function percentChange(now: number, before: number): number | null {
  if (before === 0) return null
  return Math.round(((now - before) / before) * 100)
}

export const MAX_SLOTS = 6

/**
 * Payment types as segments of one bar, biggest first. Each type keeps its color slot whatever
 * the day's order (slots go by key), and anything past the sixth folds into "Other".
 */
export function segments(payments: Overview['payments']) {
  const paid = payments.filter((p) => p.amountMinor > 0)
  const total = paid.reduce((s, p) => s + p.amountMinor, 0)
  if (total === 0) return []
  const byKey = [...paid].sort((a, b) => a.key.localeCompare(b.key))
  let kept = byKey
  if (byKey.length > MAX_SLOTS) {
    const biggest = new Set(
      [...paid]
        .sort((a, b) => b.amountMinor - a.amountMinor)
        .slice(0, MAX_SLOTS - 1)
        .map((p) => p.key),
    )
    const rest = byKey.filter((p) => !biggest.has(p.key))
    kept = [
      ...byKey.filter((p) => biggest.has(p.key)),
      {
        key: 'other',
        label: 'Other',
        amountMinor: rest.reduce((s, p) => s + p.amountMinor, 0),
      },
    ]
  }
  return kept
    .map((p, slot) => ({ ...p, slot, share: Math.round((100 * p.amountMinor) / total) }))
    .sort((a, b) => b.amountMinor - a.amountMinor)
}
