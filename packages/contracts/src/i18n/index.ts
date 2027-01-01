import { en, type MessageFormatters } from './en.js'

/**
 * Languages for what customers see online (docs/design/shop-i18n.md). No dependencies, so the
 * `<tala-shop>` widget, the checkout page and the server all use it as is.
 *
 * English is built in. Every other language is a pack the business supplies:
 *
 *     const es = { locale: 'es', messages: { 'bag.orderOnline': 'Pedir en línea', … } }
 *
 * A pack can be partial (a regional variant on top of its language, or a few changes): a key it
 * doesn't have falls back to the next pack, then to English.
 */

export * from './document.js'
export { en, type MessageFormatters }

export type ShopMessageKey = keyof typeof en

/** The full catalog. Write `messages: { … } satisfies ShopMessages` to check a complete pack. */
export type ShopMessages = { [K in ShopMessageKey]: (typeof en)[K] }

/** A language: a BCP 47 tag (`es`, `es-SV`, `pt-BR`) and its messages, all or some. */
export interface ShopLocalePack {
  locale: string
  messages: Partial<ShopMessages>
}

type Values<K extends ShopMessageKey> = (typeof en)[K] extends (v: infer V, f: never) => string
  ? [values: V]
  : (typeof en)[K] extends (v: infer V) => string
    ? [values: V]
    : []

const currencyDigits = (currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits ?? 2

export interface Translator {
  /** The locale in use: the closest one with a pack, or `en`. Dates and money use it too. */
  locale: string
  t<K extends ShopMessageKey>(key: K, ...values: Values<K>): string
  /**
   * A message by a key that came from elsewhere (the API's `messageCode`), with its values.
   * Null when there's no such message.
   */
  code(key: string | undefined | null, values?: Record<string, unknown>): string | null
  plural: MessageFormatters['plural']
  list: MessageFormatters['list']
  /** An amount in minor units, e.g. "$4.50" or "4,50 $". */
  money(amountMinor: number, currency: string): string
  /**
   * An amount without the currency, the way a printed menu shows it: "15", "3.50" (whole amounts
   * drop their decimals). For menu prices only: totals and payments keep the currency.
   */
  plainMoney(amountMinor: number, currency: string): string
  /** "10:30 AM" in the store's time zone. */
  time(at: string | Date, timeZone: string): string
  /** "10:30 AM" today, else "Friday, December 18 at 10:30 AM" (`day.at`). */
  when(at: string | Date, timeZone: string, now?: Date): string
  /** "Today", "Tomorrow", or "Friday, Dec 18", for a YYYY-MM-DD. */
  day(date: string, timeZone: string, now?: Date): string
  /** "Dec 18, 2026". */
  date(at: string | Date): string
  /** Whether `at` falls on today's date in the time zone. */
  isToday(at: string | Date, timeZone: string, now?: Date): boolean
}

// ── tags ────────────────────────────────────────────────────────────────────

/** Longest BCP 47 tag accepted (RFC 5646 recommends supporting 35 characters). */
export const LOCALE_MAX_LENGTH = 35

/** The canonical form of a BCP 47 tag (`es-sv` → `es-SV`), or null when it isn't one. */
export function canonicalLocale(tag: string | null | undefined): string | null {
  if (!tag || tag.length > LOCALE_MAX_LENGTH) return null
  try {
    return Intl.getCanonicalLocales(tag.trim())[0] ?? null
  } catch {
    return null
  }
}

/** `es-Latn-SV` → `['es-Latn-SV', 'es-Latn', 'es']`. */
function chainOf(tag: string): string[] {
  const parts = tag.split('-')
  const out: string[] = []
  for (let n = parts.length; n > 0; n--) {
    // A lone single-letter subtag (an extension's singleton) isn't a locale on its own.
    if (parts[n - 1]?.length === 1) continue
    out.push(parts.slice(0, n).join('-'))
  }
  return out
}

// ── the translator ──────────────────────────────────────────────────────────

type Message = string | ((values: never, f: MessageFormatters) => string)

export interface TranslatorOptions {
  /** Packs to choose from. Later packs for the same locale win, key by key. */
  packs?: readonly ShopLocalePack[]
  /** Called once per locale and key that falls back to English, e.g. to warn in development. */
  onMissing?: (locale: string, key: string) => void
}

const dateKey = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(at)

/**
 * A translator for `requested` (a BCP 47 tag, or a list in order of preference): the closest
 * locale with a pack (`es-SV` → `es`), then English.
 */
export function createTranslator(
  requested: string | readonly (string | null | undefined)[] | null | undefined,
  options: TranslatorOptions = {},
): Translator {
  const byLocale = new Map<string, Partial<Record<string, Message>>>()
  for (const pack of options.packs ?? []) {
    const tag = canonicalLocale(pack.locale)
    if (!tag) continue
    byLocale.set(tag.toLowerCase(), {
      ...byLocale.get(tag.toLowerCase()),
      ...(pack.messages as Record<string, Message>),
    })
  }
  const wanted = (Array.isArray(requested) ? requested : [requested])
    .map((t) => canonicalLocale(t))
    .filter((t): t is string => !!t)
  let chain: string[] = []
  for (const tag of wanted) {
    chain = chainOf(tag).filter((t) => byLocale.has(t.toLowerCase()) || t.toLowerCase() === 'en')
    if (chain.length > 0) break
  }
  const locale = chain[0] ?? 'en'
  const sources = chain
    .map((t) => byLocale.get(t.toLowerCase()))
    .filter((m): m is Partial<Record<string, Message>> => !!m)
  // English last, under any English pack (to rephrase it).
  const english = en as unknown as Record<string, Message>

  const rules = new Intl.PluralRules(locale)
  const formatters: MessageFormatters = {
    locale,
    plural: (n, forms) => forms[rules.select(n)] ?? forms.other,
    list: (items, type = 'conjunction') => new Intl.ListFormat(locale, { type }).format(items),
  }
  const warned = new Set<string>()
  const lookup = (key: string): Message | undefined => {
    for (const source of sources) {
      const m = source[key]
      if (m !== undefined) return m
    }
    const fallback = english[key]
    if (fallback !== undefined && locale.split('-')[0] !== 'en' && !warned.has(key)) {
      warned.add(key)
      options.onMissing?.(locale, key)
    }
    return fallback
  }
  const run = (m: Message, values: unknown) => {
    if (typeof m === 'string') return m
    try {
      return m((values ?? {}) as never, formatters)
    } catch {
      return ''
    }
  }

  const zoned = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, opts)
  const time = (at: string | Date, timeZone: string) =>
    zoned({ timeStyle: 'short', timeZone }).format(new Date(at))
  const isToday = (at: string | Date, timeZone: string, now = new Date()) =>
    dateKey(new Date(at), timeZone) === dateKey(now, timeZone)

  const translator: Translator = {
    locale,
    t: (key, ...values) => {
      const m = lookup(key)
      return m === undefined ? '' : run(m, values[0])
    },
    code: (key, values) => {
      if (!key) return null
      const m = lookup(key)
      return m === undefined ? null : run(m, values)
    },
    plural: formatters.plural,
    list: formatters.list,
    money: (amountMinor, currency) => {
      const digits = currencyDigits(currency)
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(amountMinor / 10 ** digits)
    },
    plainMoney: (amountMinor, currency) => {
      const digits = currencyDigits(currency)
      const shown = amountMinor % 10 ** digits === 0 ? 0 : digits
      return new Intl.NumberFormat(locale, {
        minimumFractionDigits: shown,
        maximumFractionDigits: shown,
      }).format(amountMinor / 10 ** digits)
    },
    time,
    isToday,
    when: (at, timeZone, now = new Date()) => {
      if (isToday(at, timeZone, now)) return time(at, timeZone)
      const day = zoned({ weekday: 'long', month: 'long', day: 'numeric', timeZone }).format(
        new Date(at),
      )
      return translator.t('day.at', { day, time: time(at, timeZone) })
    },
    day: (date, timeZone, now = new Date()) => {
      if (date === dateKey(now, timeZone)) return translator.t('day.today')
      if (date === dateKey(new Date(now.getTime() + 86_400_000), timeZone)) {
        return translator.t('day.tomorrow')
      }
      return zoned({ weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${date}T12:00:00Z`),
      )
    },
    date: (at) => zoned({ dateStyle: 'medium' }).format(new Date(at)),
  }
  return translator
}

// ── packs in the browser ────────────────────────────────────────────────────

/** Where packs wait for the widget and pages, in whatever order the scripts load. */
export const SHOP_LOCALES_GLOBAL = 'talaShopLocales'
/** Dispatched on `globalThis` when a pack is registered. */
export const SHOP_LOCALE_EVENT = 'tala-shop-locale'

type WithPacks = { [SHOP_LOCALES_GLOBAL]?: ShopLocalePack[] }

/**
 * Register a pack for `<tala-shop>` and the checkout page. A pack's script can do the same
 * without importing this: `(globalThis.talaShopLocales ??= []).push(pack)`, then
 * `globalThis.dispatchEvent?.(new Event('tala-shop-locale'))`.
 */
export function registerShopLocale(pack: ShopLocalePack) {
  // No DOM types here: this module also runs on the server, where it only queues.
  const g = globalThis as WithPacks & {
    Event?: new (type: string) => unknown
    dispatchEvent?: (event: unknown) => boolean
  }
  g[SHOP_LOCALES_GLOBAL] ??= []
  g[SHOP_LOCALES_GLOBAL].push(pack)
  if (g.Event && g.dispatchEvent) g.dispatchEvent(new g.Event(SHOP_LOCALE_EVENT))
}

/** The packs registered on this page so far. */
export function registeredShopLocales(): readonly ShopLocalePack[] {
  const list = (globalThis as WithPacks)[SHOP_LOCALES_GLOBAL]
  return Array.isArray(list) ? list : []
}
