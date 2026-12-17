import { localClock } from './promotions.js'

/**
 * Pickup times for online orders (docs/design/online-ordering.md): as soon as possible while
 * the store's online ordering hours are on, or a time later on the store's slot step: today, or
 * on one of the next `onlineDaysAhead` days (docs/design/online-ordering-2.md).
 * Pure (Intl only), so the API and a storefront agree.
 */

export interface OnlineHoursEntry {
  /** 0 = Sunday. */
  day: number
  /** "HH:MM", local time. */
  from: string
  /** "HH:MM", after `from` (no running past midnight). */
  until: string
}

export interface PickupSettings {
  onlineOrders: boolean
  onlineHours: readonly OnlineHoursEntry[]
  onlinePrepMinutes: number
  onlineSlotMinutes: number
  /** Later days offered, 0 to 14. Missing or 0: today only. */
  onlineDaysAhead?: number
  timezone: string
}

export interface PickupDay {
  /** The local date, YYYY-MM-DD. */
  date: string
  slots: Date[]
}

export interface PickupOptions {
  /** As soon as possible is possible now: open, with time to make it before closing. */
  asap: boolean
  /** When an order placed now would be ready, if `asap`. */
  asapReadyAt: Date | null
  /** Pickup times left today. */
  slots: Date[]
  /** Today and each later day offered that has pickup times, in order. */
  days: PickupDay[]
  /** Something can be ordered now (as soon as possible or for later). */
  accepting: boolean
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

const dateFormats = new Map<string, Intl.DateTimeFormat>()

/** The local date of an instant, YYYY-MM-DD. */
export function localDate(at: Date, timeZone: string) {
  let format = dateFormats.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    dateFormats.set(timeZone, format)
  }
  return format.format(at)
}

export function pickupOptions(store: PickupSettings, now: Date = new Date()): PickupOptions {
  const none = { asap: false, asapReadyAt: null, slots: [], days: [], accepting: false }
  if (!store.onlineOrders) return none
  const at = new Date(Math.floor(now.getTime() / 60_000) * 60_000)
  const { day, minutes } = localClock(at, store.timezone)
  const prep = Math.max(0, store.onlinePrepMinutes)
  const step = Math.max(5, store.onlineSlotMinutes)
  const ready = minutes + prep
  const ahead = Math.min(14, Math.max(0, Math.floor(store.onlineDaysAhead ?? 0)))

  /** Local time `m` on the day `offset` days from today, as an instant (DST-aware). */
  const localAt = (offset: number, m: number) => {
    const guess = new Date(at.getTime() + (offset * 1440 + m - minutes) * 60_000)
    // A DST change in between shifts the guess by the change; read the clock and correct once.
    let drift = m - localClock(guess, store.timezone).minutes
    if (drift > 720) drift -= 1440
    if (drift < -720) drift += 1440
    return new Date(guess.getTime() + drift * 60_000)
  }
  const intervalsOn = (weekday: number) =>
    store.onlineHours
      .filter((h) => h.day === weekday)
      .map((h) => ({ from: minutesOf(h.from), until: minutesOf(h.until) }))
      .filter((h) => h.until > h.from)
      .sort((a, b) => a.from - b.from)

  const todays = intervalsOn(day)
  const asap = todays.some((h) => minutes >= h.from && ready <= h.until)
  const slots: Date[] = []
  for (const h of todays) {
    const earliest = Math.max(h.from + prep, ready)
    for (let m = Math.ceil(earliest / step) * step; m < h.until; m += step) {
      // Later than as soon as possible would be, so it's a real choice.
      if (m > ready || !asap) slots.push(localAt(0, m))
    }
  }

  const days: PickupDay[] = []
  if (slots.length > 0) days.push({ date: localDate(at, store.timezone), slots })
  for (let offset = 1; offset <= ahead; offset++) {
    const daySlots: Date[] = []
    for (const h of intervalsOn((day + offset) % 7)) {
      for (let m = Math.ceil((h.from + prep) / step) * step; m < h.until; m += step) {
        daySlots.push(localAt(offset, m))
      }
    }
    const first = daySlots[0]
    if (first) days.push({ date: localDate(first, store.timezone), slots: daySlots })
  }

  return {
    asap,
    asapReadyAt: asap ? localAt(0, ready) : null,
    slots,
    days,
    accepting: asap || days.length > 0,
  }
}

/**
 * When an unpaid order is canceled: 15 minutes, or until 30 minutes before a later pickup, but
 * within 24 hours, so an order for next week doesn't hold its stock unpaid for a week.
 */
export function paymentDueAt(placedAt: Date, pickupAt: Date | null) {
  const soonest = placedAt.getTime() + 15 * 60_000
  if (!pickupAt) return new Date(soonest)
  const latest = placedAt.getTime() + 24 * 60 * 60_000
  return new Date(Math.min(latest, Math.max(soonest, pickupAt.getTime() - 30 * 60_000)))
}
