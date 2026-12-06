import { HttpError } from '../errors.js'

/**
 * Keyset pagination over a sort key and the id as tie-breaker, for lists that aren't in id
 * order (ids from clients aren't time-ordered). The cursor is opaque: base64url JSON of the
 * last row's sort value and id.
 */
export type SortValue = string | number

export function encodeCursor(value: SortValue | Date, id: string) {
  const v = value instanceof Date ? value.toISOString() : value
  return btoa(JSON.stringify([v, id]))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function decodeCursor(cursor: string): [SortValue, string] {
  try {
    const json = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))
    const [value, id] = JSON.parse(json) as [unknown, unknown]
    if ((typeof value === 'string' || typeof value === 'number') && typeof id === 'string') {
      return [value, id]
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, 'validation_error', 'Invalid cursor')
}

/**
 * The rows after the cursor, for `orderBy: [{ [field]: direction }, { id: direction }]`.
 * `asDate` turns the cursor's value back into a Date for timestamp fields.
 */
export function afterCursor(
  field: string,
  direction: 'asc' | 'desc',
  cursor: string | undefined,
  asDate = false,
): Record<string, unknown> {
  if (!cursor) return {}
  const [raw, id] = decodeCursor(cursor)
  const value = asDate ? new Date(raw) : raw
  if (asDate && Number.isNaN((value as Date).getTime())) {
    throw new HttpError(400, 'validation_error', 'Invalid cursor')
  }
  const op = direction === 'desc' ? 'lt' : 'gt'
  return { OR: [{ [field]: { [op]: value } }, { [field]: value, id: { [op]: id } }] }
}

/** A page of rows and the cursor after its last row. */
export function toKeysetPage<T extends { id: string }>(
  rows: T[],
  limit: number,
  sortValue: (row: T) => SortValue | Date,
) {
  const data = rows.slice(0, limit)
  const last = data.at(-1)
  return {
    data,
    nextCursor: rows.length > limit && last ? encodeCursor(sortValue(last), last.id) : null,
  }
}
