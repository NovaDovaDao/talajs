/** The widget's cart: pure functions over plain data, kept in localStorage. */

import type { Translator } from '@talajs/contracts/i18n'

export interface CartLine {
  /** Same variant and choices = same line. */
  key: string
  itemId: string
  variantId: string
  name: string
  /** E.g. "16oz"; null for single-variant items. */
  variantName: string | null
  modifierIds: string[]
  modifierNames: string[]
  /** The variant's price plus its choices', each. */
  unitMinor: number
  quantity: number
}

export const MAX_QUANTITY = 50

export const lineKey = (variantId: string, modifierIds: string[]) =>
  [variantId, ...[...modifierIds].sort()].join(':')

export function addLine(cart: CartLine[], line: Omit<CartLine, 'key'>): CartLine[] {
  const key = lineKey(line.variantId, line.modifierIds)
  const existing = cart.find((l) => l.key === key)
  if (!existing) return [...cart, { ...line, key, quantity: Math.min(line.quantity, MAX_QUANTITY) }]
  return cart.map((l) =>
    l.key === key ? { ...l, quantity: Math.min(l.quantity + line.quantity, MAX_QUANTITY) } : l,
  )
}

/** Zero or less removes the line. */
export function setQuantity(cart: CartLine[], key: string, quantity: number): CartLine[] {
  if (quantity <= 0) return cart.filter((l) => l.key !== key)
  return cart.map((l) => (l.key === key ? { ...l, quantity: Math.min(quantity, MAX_QUANTITY) } : l))
}

export const cartCount = (cart: CartLine[]) => cart.reduce((n, l) => n + l.quantity, 0)
export const cartTotal = (cart: CartLine[]) =>
  cart.reduce((n, l) => n + l.unitMinor * l.quantity, 0)

/**
 * Whether a choice of modifiers satisfies each group's limits; the first problem, in the
 * translator's language, or null.
 */
export function choiceProblem(
  groups: { id: string; name: string; minSelect: number; maxSelect: number }[],
  chosen: Record<string, string[]>,
  tr: Pick<Translator, 't'>,
): string | null {
  for (const g of groups) {
    const n = chosen[g.id]?.length ?? 0
    if (n < g.minSelect) {
      return g.minSelect === 1
        ? tr.t('item.chooseOne', { group: g.name })
        : tr.t('item.chooseN', { count: g.minSelect, group: g.name })
    }
    if (n > g.maxSelect) return tr.t('item.chooseUpTo', { max: g.maxSelect, group: g.name })
  }
  return null
}

/** Minor units per whole unit of a currency: 2 for USD, 0 for JPY. */
export const currencyDigits = (currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits ?? 2

/** Formats an amount as the checkout page does, without loading contracts (zod) into the widget. */
export function money(amountMinor: number, currency: string) {
  const digits = currencyDigits(currency)
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amountMinor / 10 ** digits)
}

/** A tip of `percent` on `totalMinor`, rounded to the minor unit. */
export const tipFor = (totalMinor: number, percent: number) =>
  Math.round((totalMinor * percent) / 100)

/** What a points balance is worth, in minor units, at `redemptionRate` points per whole unit. */
export const pointsWorth = (points: number, redemptionRate: number, currency: string) =>
  points <= 0 ? 0 : Math.floor((points * 10 ** currencyDigits(currency)) / redemptionRate)

interface MenuForReorder {
  items: {
    id: string
    name: string
    modifierGroupIds: string[]
    variants: { id: string; name: string; priceMinor: number }[]
  }[]
  modifierGroups: {
    id: string
    modifiers: { id: string; name: string; priceDeltaMinor: number }[]
  }[]
}

/**
 * A past order's lines, as cart lines at today's prices. Lines whose item or choices aren't on
 * the menu any more are skipped, by name.
 */
export function reorderLines(
  menu: MenuForReorder,
  past: { name: string; variantId: string; quantity: number; modifierIds: string[] }[],
): { lines: Omit<CartLine, 'key'>[]; skipped: string[] } {
  const lines: Omit<CartLine, 'key'>[] = []
  const skipped: string[] = []
  for (const p of past) {
    const item = menu.items.find((i) => i.variants.some((v) => v.id === p.variantId))
    const variant = item?.variants.find((v) => v.id === p.variantId)
    const offered = new Map(
      (item?.modifierGroupIds ?? [])
        .flatMap((id) => menu.modifierGroups.find((g) => g.id === id)?.modifiers ?? [])
        .map((m) => [m.id, m]),
    )
    const modifiers = p.modifierIds.map((id) => offered.get(id))
    if (!item || !variant || modifiers.some((m) => !m)) {
      skipped.push(p.name)
      continue
    }
    const chosen = modifiers.filter((m): m is NonNullable<typeof m> => !!m)
    lines.push({
      itemId: item.id,
      variantId: variant.id,
      name: item.name,
      variantName: item.variants.length > 1 ? variant.name : null,
      modifierIds: chosen.map((m) => m.id),
      modifierNames: chosen.map((m) => m.name),
      unitMinor: variant.priceMinor + chosen.reduce((s, m) => s + m.priceDeltaMinor, 0),
      quantity: p.quantity,
    })
  }
  return { lines, skipped }
}
