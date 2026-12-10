/** Minutes waiting, and how worried to be: amber from 8 minutes, red from 15. */
export function waiting(sinceIso: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 60_000))
  return {
    label: minutes < 1 ? 'Just now' : `${minutes} min`,
    level: minutes >= 15 ? 'late' : minutes >= 8 ? 'slow' : 'ok',
  } as const
}
