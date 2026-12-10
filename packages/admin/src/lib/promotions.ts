export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** "Any way of paying" in the payment select. */
export const ANY = 'any'

/** "Mon–Fri 15:00–17:00", "Sat, Sun 10:00–12:00", "22:00–02:00". */
export function scheduleLabel(s: { days?: number[] | undefined; from: string; to: string }) {
  const days = [...(s.days ?? [])].sort((a, b) => a - b)
  const run =
    days.length > 2 && days.every((d, i) => i === 0 || d === (days[i - 1] ?? 0) + 1)
      ? `${DAYS[days[0] ?? 0]}–${DAYS[days.at(-1) ?? 0]}`
      : days.map((d) => DAYS[d]).join(', ')
  return `${days.length === 0 || days.length === 7 ? '' : `${run} `}${s.from}–${s.to}`
}
