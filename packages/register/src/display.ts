import { imageSrc, type Order } from '@talajs/contracts'
import type { Cart, CatalogIndex } from './cart'

/**
 * What the customer-facing display shows. The register sends a new state whenever it changes;
 * the display keeps nothing of its own, so it can be closed and reopened at any time.
 */
export type DisplayState =
  | { kind: 'idle'; storeName: string }
  | ({ kind: 'cart' } & DisplayOrder)
  | ({ kind: 'pay'; paidMinor: number; dueMinor: number; qr: DisplayQr | null } & DisplayOrder)
  | {
      kind: 'done'
      storeName: string
      currency: string
      totalMinor: number
      changeMinor: number
    }

export interface DisplayOrder {
  storeName: string
  currency: string
  lines: DisplayLine[]
  /** Taken off by discounts and promotions. */
  discountMinor: number
  taxMinor: number
  totalMinor: number
  /** Prices already include tax: tax is shown as "includes", not added. */
  pricesIncludeTax: boolean
}

export interface DisplayLine {
  key: string
  name: string
  /** Size and choices, e.g. "12 oz · Oat milk". */
  detail: string | null
  quantity: number
  amountMinor: number
  imageUrl: string | null
}

/** A payment the customer completes on their phone: scan, then pay. */
export interface DisplayQr {
  url: string
  /** The way to pay, e.g. "USDC". */
  label: string
  expiresAt: string | null
}

/**
 * Carries display states to the customer display. In the admin it's a `BroadcastChannel` to a
 * second window; the POS app can send them over the local network. Sending must never throw or
 * wait: a sale never depends on the display.
 */
export interface DisplayChannel {
  send(state: DisplayState): void
}

const picture = (index: CatalogIndex, itemId: string | undefined) => {
  const image = itemId ? index.items.get(itemId)?.images?.[0] : undefined
  return image ? imageSrc(image, 192) : null
}

/** The cart, before it's charged. */
export function cartDisplay(
  cart: Pick<Cart, 'lines' | 'totals'>,
  index: CatalogIndex,
  store: { name: string; pricesIncludeTax: boolean },
): DisplayOrder {
  const totals = cart.totals
  return {
    storeName: store.name,
    currency: index.currency,
    pricesIncludeTax: store.pricesIncludeTax,
    lines: cart.lines.map((l, i) => {
      const item = index.items.get(l.itemId)
      const variant = item?.variants.find((v) => v.id === l.variantId)
      const multi = item ? index.liveVariants(item).length > 1 : false
      const detail = [
        multi ? variant?.name : undefined,
        ...l.modifierIds.map((id) => index.modifiers.get(id)?.name),
      ].filter(Boolean)
      return {
        key: l.key,
        name: item?.name ?? 'Item',
        detail: detail.join(' · ') || null,
        quantity: l.quantity,
        amountMinor: totals.lines[i]?.lineTotalMinor ?? 0,
        imageUrl: picture(index, l.itemId),
      }
    }),
    discountMinor: 0,
    taxMinor: totals.taxMinor,
    totalMinor: totals.totalMinor,
  }
}

/** An order being paid: its own lines, with discounts and promotions as the server priced them. */
export function orderDisplay(
  order: Order,
  index: CatalogIndex,
  store: { name: string; pricesIncludeTax: boolean },
): DisplayOrder {
  return {
    storeName: store.name,
    currency: order.currency,
    pricesIncludeTax: store.pricesIncludeTax,
    lines: order.lines
      .filter((l) => !l.voidedAt)
      .map((l) => {
        const item = l.variantId ? index.itemOfVariant.get(l.variantId) : undefined
        // The size only matters when there's a choice of sizes.
        const multi = item ? index.liveVariants(item).length > 1 : true
        const detail = [multi ? l.variantName : null, ...l.modifiers.map((m) => m.name)].filter(
          Boolean,
        )
        return {
          key: l.id,
          name: l.itemName,
          detail: detail.join(' · ') || null,
          quantity: l.quantity,
          amountMinor: l.lineTotalMinor,
          imageUrl: picture(index, item?.id),
        }
      }),
    discountMinor: order.discountMinor,
    taxMinor: order.taxMinor,
    totalMinor: order.totalMinor,
  }
}
