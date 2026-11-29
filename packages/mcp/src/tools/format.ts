import { formatMoney } from '@talajs/contracts'

/** Money for a model: exact minor units plus how a person would write it. */
export const money = (minor: number, currency: string) => ({
  minor,
  formatted: formatMoney(minor, currency),
})

/** An instant as local time in the store's time zone, with the offset, e.g. `2026-11-29 08:15 -05:00`. */
export function localTime(iso: string | null | undefined, timezone: string) {
  if (!iso) return null
  const date = new Date(iso)
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  )
  const offset = (parts.timeZoneName ?? 'GMT').replace('GMT', '') || '+00:00'
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${offset}`
}

/** Today's date in a time zone, `YYYY-MM-DD`. */
export const today = (timezone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
