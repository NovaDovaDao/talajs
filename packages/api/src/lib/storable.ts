import type { Transmission } from '../fiscal.js'

// What an authority answers is stored and shown in a review item. Postgres refuses NUL and half of
// a surrogate pair, and then the answer and its review item would be lost.

const TEXT_MAX = 1000
/** For each text and list inside a stored answer. */
const JSON_TEXT_MAX = 10_000
const JSON_LIST_MAX = 100

export function storableText(text: unknown, max = TEXT_MAX) {
  const all = String(text)
  return (all.length > max ? `${all.slice(0, max - 1)}…` : all)
    .replaceAll('\0', '\ufffd')
    .replace(/\p{Surrogate}/gu, '\ufffd')
}

function storableJson(value: unknown): unknown {
  if (typeof value === 'string') return storableText(value, JSON_TEXT_MAX)
  if (Array.isArray(value)) return value.slice(0, JSON_LIST_MAX).map(storableJson)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, JSON_LIST_MAX)
      .map(([key, v]) => [storableText(key), storableJson(v)]),
  )
}

/** An authority's answer, as it can be stored. */
export const storableAnswer = <T extends Transmission>(t: T): T => ({
  ...t,
  ...('message' in t ? { message: storableText(t.message) } : {}),
  ...('stamp' in t ? { stamp: storableText(t.stamp) } : {}),
  ...('response' in t ? { response: storableJson(t.response) } : {}),
})
