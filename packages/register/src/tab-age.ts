import { useEffect, useState } from 'react'

/**
 * How long a tab has been open, for spotting forgotten ones: `long` after 3 hours (worth a look),
 * `stale` after 12 (most likely left open at closing).
 */
export interface TabAge {
  /** "25 min", "2 h 5 min", "1 day". */
  label: string
  level: 'ok' | 'long' | 'stale'
}

const HOUR = 3_600_000

export function tabAge(openedAt: string | Date, now: Date = new Date()): TabAge {
  const ms = Math.max(0, now.getTime() - new Date(openedAt).getTime())
  const minutes = Math.floor(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const label =
    days >= 1
      ? `${days} day${days > 1 ? 's' : ''}`
      : hours >= 1
        ? `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
        : `${minutes} min`
  return { label, level: ms >= 12 * HOUR ? 'stale' : ms >= 3 * HOUR ? 'long' : 'ok' }
}

/** Tailwind classes for an age: quiet, amber, red. */
export const tabAgeClass: Record<TabAge['level'], string> = {
  ok: 'text-muted-foreground',
  long: 'text-amber-600 dark:text-amber-400',
  stale: 'font-medium text-destructive',
}

/** The time now, updated every minute: for ages that count up on screen. */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}
