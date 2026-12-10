/** The business day it is now in a time zone, with the day cut-off (minutes after midnight). */
export function businessToday(timeZone: string, cutoffMinutes: number, now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute', string>
  const date = `${p.year}-${p.month}-${p.day}`
  return Number(p.hour) * 60 + Number(p.minute) < cutoffMinutes ? shiftDay(date, -1) : date
}

export const shiftDay = (day: string, delta: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10)
