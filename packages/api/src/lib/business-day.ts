/**
 * Business days: a store's local date, where the day ends at `cutoffMinutes` after local midnight
 * rather than at midnight, so a bar's 22:00–02:00 shift belongs to the evening it started.
 * Dates are `YYYY-MM-DD` strings; instants are `Date`s (UTC).
 */

const parts = (at: Date, timezone: string) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  )
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    seconds: Number(p.second),
  }
}

export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The business day an instant falls on, in a store's time zone. */
export function businessDayOf(at: Date, timezone: string, cutoffMinutes: number) {
  const local = parts(at, timezone)
  return local.minutes < cutoffMinutes ? addDays(local.date, -1) : local.date
}

/** The UTC instant of a local wall-clock time in a time zone. */
export function zonedTime(date: string, minutes: number, timezone: string) {
  // Guess as if UTC, then correct by the zone's offset at that moment (twice, for DST edges).
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000
  let guess = wall
  for (let i = 0; i < 2; i++) {
    const local = parts(new Date(guess), timezone)
    const seen =
      Date.parse(`${local.date}T00:00:00Z`) + local.minutes * 60_000 + local.seconds * 1000
    guess += wall - seen
  }
  return new Date(guess)
}

/** When a business day ends: the next local day at the cut-off. */
export const businessDayEnd = (day: string, timezone: string, cutoffMinutes: number) =>
  zonedTime(addDays(day, 1), cutoffMinutes, timezone)

/** Today's business day in a store's time zone. */
export const today = (timezone: string, cutoffMinutes: number) =>
  businessDayOf(new Date(), timezone, cutoffMinutes)

export type PayPeriodKind = 'WEEKLY' | 'BIWEEKLY' | 'SEMI_MONTHLY'

/** The pay period (first and last business day, inclusive) containing `day`. */
export function payPeriodOf(day: string, kind: PayPeriodKind, anchor: string) {
  if (kind === 'SEMI_MONTHLY') {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number]
    const month = `${y}-${String(m).padStart(2, '0')}`
    if (d <= 15) return { start: `${month}-01`, end: `${month}-15` }
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return { start: `${month}-16`, end: `${month}-${String(last).padStart(2, '0')}` }
  }
  const length = kind === 'WEEKLY' ? 7 : 14
  const offset = Math.round((Date.parse(day) - Date.parse(anchor)) / 86_400_000)
  const k = Math.floor(offset / length)
  const start = addDays(anchor, k * length)
  return { start, end: addDays(start, length - 1) }
}
