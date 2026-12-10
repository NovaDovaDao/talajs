import { type Item, type ModifierGroup, priceOrder, uuidv7 } from '@talajs/contracts'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { Catalog, LineInput } from './data'

export interface CartLine {
  key: string
  itemId: string
  variantId: string
  modifierIds: string[]
  quantity: number
  note: string
}

const sameChoice = (a: Omit<CartLine, 'key' | 'quantity'>, b: Omit<CartLine, 'key' | 'quantity'>) =>
  a.variantId === b.variantId &&
  a.note === b.note &&
  a.modifierIds.length === b.modifierIds.length &&
  a.modifierIds.every((id) => b.modifierIds.includes(id))

/** Lookups over a catalog: live variants, store prices, modifiers, tax rates. */
export function useCatalogIndex(catalog: Catalog | undefined) {
  return useMemo(() => {
    const settings = new Map((catalog?.storeItems ?? []).map((s) => [s.itemId, s]))
    const rates = new Map((catalog?.taxRates ?? []).map((r) => [r.id, r.rateBps]))
    const groups = new Map((catalog?.modifierGroups ?? []).map((g) => [g.id, g]))
    const modifiers = new Map(
      (catalog?.modifierGroups ?? []).flatMap((g) => g.modifiers.map((m) => [m.id, m] as const)),
    )
    const items = new Map((catalog?.items ?? []).map((i) => [i.id, i]))
    const itemOfVariant = new Map(
      (catalog?.items ?? []).flatMap((i) => i.variants.map((v) => [v.id, i] as const)),
    )
    const currency = catalog?.store.currency ?? 'USD'
    const liveVariants = (item: Item) =>
      item.variants.filter((v) => !v.archivedAt && v.currency === currency)
    const unitPrice = (item: Item, variantId: string) =>
      settings.get(item.id)?.priceOverrideMinor ??
      item.variants.find((v) => v.id === variantId)?.priceMinor ??
      0
    const groupsOf = (item: Item) =>
      item.modifierGroupIds
        .map((id) => groups.get(id))
        .filter((g): g is ModifierGroup => !!g && !g.archivedAt)
    /** Needs the item sheet: a size to choose, or modifiers someone must pick. */
    const needsChoice = (item: Item) =>
      liveVariants(item).length > 1 || groupsOf(item).some((g) => g.minSelect > 0)
    const sellable = (item: Item) =>
      !item.archivedAt &&
      liveVariants(item).length > 0 &&
      settings.get(item.id)?.available !== false
    /** On the menu here, but marked sold out at this store. */
    const soldOut = (item: Item) =>
      !item.archivedAt &&
      liveVariants(item).length > 0 &&
      settings.get(item.id)?.available === false
    return {
      currency,
      items,
      itemOfVariant,
      modifiers,
      rates,
      liveVariants,
      unitPrice,
      groupsOf,
      needsChoice,
      sellable,
      soldOut,
      /** Pinned first in the Popular row at this store. */
      pinned: (item: Item) => settings.get(item.id)?.pinned === true,
    }
  }, [catalog])
}
export type CatalogIndex = ReturnType<typeof useCatalogIndex>

/** The cart: lines, adding (identical choices merge), quantities, and its priced totals. */
export function useCart(catalog: Catalog | undefined, index: CatalogIndex) {
  const [lines, setState] = useState<CartLine[]>([])
  // The latest lines, so adding can work out (and undo) a merge without waiting for a render.
  const current = useRef<CartLine[]>([])
  const setLines = useCallback((next: CartLine[]) => {
    current.current = next
    setState(next)
  }, [])

  /** Add a line (merging into an identical one). Returns an undo. */
  const add = useCallback(
    (line: Omit<CartLine, 'key'>) => {
      const same = current.current.find((l) => sameChoice(l, line))
      const key = same?.key ?? crypto.randomUUID()
      setLines(
        same
          ? current.current.map((l) =>
              l.key === key ? { ...l, quantity: l.quantity + line.quantity } : l,
            )
          : [...current.current, { ...line, key }],
      )
      return () =>
        setLines(
          current.current.flatMap((l) => {
            if (l.key !== key) return [l]
            const quantity = l.quantity - line.quantity
            return quantity > 0 ? [{ ...l, quantity }] : []
          }),
        )
    },
    [setLines],
  )

  const setQuantity = useCallback(
    (key: string, quantity: number) =>
      setLines(
        quantity <= 0
          ? current.current.filter((l) => l.key !== key)
          : current.current.map((l) => (l.key === key ? { ...l, quantity } : l)),
      ),
    [setLines],
  )

  const totals = useMemo(
    () =>
      priceOrder({
        currency: index.currency,
        pricesIncludeTax: catalog?.store.pricesIncludeTax ?? false,
        lines: lines.map((l) => {
          const item = index.items.get(l.itemId)
          return {
            unitPriceMinor: item ? index.unitPrice(item, l.variantId) : 0,
            quantity: l.quantity,
            modifierDeltasMinor: l.modifierIds.map(
              (id) => index.modifiers.get(id)?.priceDeltaMinor ?? 0,
            ),
            taxRateBps: item?.taxRateId ? (index.rates.get(item.taxRateId) ?? 0) : 0,
          }
        }),
      }),
    [lines, catalog, index],
  )

  const toInput = useCallback(
    (): LineInput[] =>
      lines.map((l) => ({
        id: uuidv7(),
        variantId: l.variantId,
        quantity: l.quantity,
        modifierIds: l.modifierIds,
        ...(l.note.trim() ? { note: l.note.trim() } : {}),
      })),
    [lines],
  )

  return {
    lines,
    add,
    setQuantity,
    clear: useCallback(() => setLines([]), [setLines]),
    totals,
    count: lines.reduce((n, l) => n + l.quantity, 0),
    toInput,
  }
}
export type Cart = ReturnType<typeof useCart>
