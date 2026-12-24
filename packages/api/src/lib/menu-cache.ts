/**
 * The public shop menu, kept in isolate memory for a few seconds (docs/design/worker-cpu.md).
 * Every visitor gets the same menu until something changes, and building it is the most
 * expensive public request. An entry is dropped after `MENU_TTL_MS`, or as soon as this isolate
 * handles a write for the business (any change through the API, an order placed in the shop).
 * Writes handled by other isolates show within the TTL. Only menus taking orders are kept, so a
 * closed shop reopens on the next request (like payment checks, payment-modules.ts).
 */
export const MENU_TTL_MS = 15_000
const MAX_ENTRIES = 500

interface Entry {
  at: number
  tenantId: string
  version: number
  body: string
  etag: string
}

const entries = new Map<string, Entry>()
const versions = new Map<string, number>()

/** Something about this business changed: its menus are built again on the next request. */
export function menuChanged(tenantId: string): void {
  versions.set(tenantId, (versions.get(tenantId) ?? 0) + 1)
}

export function cachedMenu(key: string): Entry | null {
  const entry = entries.get(key)
  if (!entry) return null
  if (
    Date.now() - entry.at >= MENU_TTL_MS ||
    entry.version !== (versions.get(entry.tenantId) ?? 0)
  ) {
    entries.delete(key)
    return null
  }
  return entry
}

/** The menu's ETag, and keeps it for the next request when `keep` is set. */
export async function menuEntry(
  key: string,
  tenantId: string,
  body: string,
  { keep }: { keep: boolean },
): Promise<Entry> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const hex = [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  const entry = {
    at: Date.now(),
    tenantId,
    version: versions.get(tenantId) ?? 0,
    body,
    etag: `"${hex}"`,
  }
  entries.delete(key)
  if (!keep) return entry
  entries.set(key, entry)
  // Maps iterate in insertion order: the first key is the oldest.
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value
    if (oldest === undefined) break
    entries.delete(oldest)
  }
  return entry
}

/** Does the client already have this version (`If-None-Match`)? */
export function notModified(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false
  return ifNoneMatch
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === etag || tag === '*')
}
