import { localClock } from './promotions.js'

/**
 * Pickup times for online orders (docs/design/online-ordering.md): as soon as possible while
 * the store's online ordering hours are on, or a time later today on the store's slot step.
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
  timezone: string
}

export interface PickupOptions {
  /** As soon as possible is possible now: open, with time to make it before closing. */
  asap: boolean
  /** When an order placed now would be ready, if `asap`. */
  asapReadyAt: Date | null
  /** Pickup times left today. */
  slots: Date[]
  /** Something can be ordered now (as soon as possible or for later). */
  accepting: boolean
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

export function pickupOptions(store: PickupSettings, now: Date = new Date()): PickupOptions {
  const none = { asap: false, asapReadyAt: null, slots: [], accepting: false }
  if (!store.onlineOrders) return none
  const at = new Date(Math.floor(now.getTime() / 60_000) * 60_000)
  const { day, minutes } = localClock(at, store.timezone)
  // A local time today as an instant (a DST change today shifts times after it by an hour).
  const today = (m: number) => new Date(at.getTime() + (m - minutes) * 60_000)
  const prep = Math.max(0, store.onlinePrepMinutes)
  const step = Math.max(5, store.onlineSlotMinutes)
  const ready = minutes + prep

  const intervals = store.onlineHours
    .filter((h) => h.day === day)
    .map((h) => ({ from: minutesOf(h.from), until: minutesOf(h.until) }))
    .filter((h) => h.until > h.from)
    .sort((a, b) => a.from - b.from)

  const asap = intervals.some((h) => minutes >= h.from && ready <= h.until)
  const slots: Date[] = []
  for (const h of intervals) {
    const earliest = Math.max(h.from + prep, ready)
    for (let m = Math.ceil(earliest / step) * step; m < h.until; m += step) {
      // Later than as soon as possible would be, so it's a real choice.
      if (m > ready || !asap) slots.push(today(m))
    }
  }
  return {
    asap,
    asapReadyAt: asap ? today(ready) : null,
    slots,
    accepting: asap || slots.length > 0,
  }
}

/** When an unpaid order is canceled: 15 minutes, or until 30 minutes before a later pickup. */
export function paymentDueAt(placedAt: Date, pickupAt: Date | null) {
  const soonest = placedAt.getTime() + 15 * 60_000
  if (!pickupAt) return new Date(soonest)
  return new Date(Math.max(soonest, pickupAt.getTime() - 30 * 60_000))
}
