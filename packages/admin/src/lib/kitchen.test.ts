import { describe, expect, it } from 'vitest'
import { waiting } from './kitchen'

describe('waiting', () => {
  const at = Date.parse('2026-12-09T12:00:00Z')
  const since = (min: number) => new Date(at - min * 60_000).toISOString()
  it('says how long a ticket has waited, and flags slow and late ones', () => {
    expect(waiting(since(0.5), at)).toEqual({ label: 'Just now', level: 'ok' })
    expect(waiting(since(7), at)).toEqual({ label: '7 min', level: 'ok' })
    expect(waiting(since(8), at)).toEqual({ label: '8 min', level: 'slow' })
    expect(waiting(since(15), at)).toEqual({ label: '15 min', level: 'late' })
  })
})
