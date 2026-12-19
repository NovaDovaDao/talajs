import type { Order } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Ellipsis, MapPin, Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react'
import type { Cart, CatalogIndex } from '../cart'
import { money } from '../money'

export interface CartActions {
  /** The tab the cart's lines go to, if one is chosen. */
  target: Order | null
  onClearTarget: () => void
  onCharge: () => void
  onOpenTab: () => void
  onAddToTab: () => void
  busy: boolean
  /** A table picked on the floor: Open tab opens it there, named after the table. */
  seat?: string | null
  onClearSeat?: () => void
  /** More for the chosen tab: another round, move, merge, hand off. */
  onTabActions?: () => void
}

function Lines({ cart, index }: { cart: Cart; index: CatalogIndex }) {
  if (cart.lines.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
        <ShoppingBag className="size-8" />
        <p>Tap items to add them.</p>
      </div>
    )
  }
  return (
    <ul className="flex flex-col divide-y">
      {cart.lines.map((l, i) => {
        const item = index.items.get(l.itemId)
        const variant = item?.variants.find((v) => v.id === l.variantId)
        const mods = l.modifierIds.map((id) => index.modifiers.get(id)?.name).filter(Boolean)
        const multi = item ? index.liveVariants(item).length > 1 : false
        return (
          <li key={l.key} className="flex flex-col gap-1 py-2">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {item?.name ?? 'Item'}
                  {multi && variant && ` · ${variant.name}`}
                </div>
                {mods.length > 0 && (
                  <div className="text-sm text-muted-foreground">{mods.join(', ')}</div>
                )}
                {l.note && <div className="text-sm italic">{l.note}</div>}
              </div>
              <span className="tabular-nums">
                {money(cart.totals.lines[i]?.lineTotalMinor ?? 0, index.currency)}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-touch"
                variant="ghost"
                aria-label={l.quantity === 1 ? `Remove ${item?.name}` : `One less ${item?.name}`}
                onClick={() => cart.setQuantity(l.key, l.quantity - 1)}
              >
                {l.quantity === 1 ? <Trash2 /> : <Minus />}
              </Button>
              <span className="w-8 text-center tabular-nums">{l.quantity}</span>
              <Button
                size="icon-touch"
                variant="ghost"
                aria-label={`One more ${item?.name}`}
                onClick={() => cart.setQuantity(l.key, l.quantity + 1)}
              >
                <Plus />
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Target({ actions, currency }: { actions: CartActions; currency: string }) {
  const t = actions.target
  if (!t) {
    if (!actions.seat) return null
    return (
      <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 p-2 pl-3 text-sm">
        <MapPin className="size-4 shrink-0" />
        <div className="min-w-0 flex-1 truncate font-medium">New tab at {actions.seat}</div>
        <Button
          size="icon-touch"
          variant="ghost"
          aria-label="Don't open a tab at this table"
          onClick={actions.onClearSeat}
        >
          <X />
        </Button>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 p-2 pl-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">
          {t.tabName ?? `Order ${t.number}`}
          {t.tableName && t.tableName !== t.tabName && (
            <span className="font-normal text-muted-foreground"> · {t.tableName}</span>
          )}
        </div>
        <div className="text-muted-foreground tabular-nums">
          {money(t.totalMinor, currency)} so far · {money(t.balanceDueMinor, currency)} due
        </div>
      </div>
      {actions.onTabActions && (
        <Button
          size="icon-touch"
          variant="ghost"
          aria-label="More for this tab"
          onClick={actions.onTabActions}
        >
          <Ellipsis />
        </Button>
      )}
      <Button
        size="icon-touch"
        variant="ghost"
        aria-label="Stop adding to this tab"
        onClick={actions.onClearTarget}
      >
        <X />
      </Button>
    </div>
  )
}

function Totals({ cart, currency }: { cart: Cart; currency: string }) {
  return (
    <dl className="grid grid-cols-2 gap-1 text-sm">
      {!cart.totals.pricesIncludeTax && (
        <>
          <dt className="text-muted-foreground">Subtotal</dt>
          <dd className="text-right tabular-nums">{money(cart.totals.subtotalMinor, currency)}</dd>
          <dt className="text-muted-foreground">Tax</dt>
          <dd className="text-right tabular-nums">{money(cart.totals.taxMinor, currency)}</dd>
        </>
      )}
      <dt className="text-lg font-semibold">Total</dt>
      <dd className="text-right text-lg font-semibold tabular-nums" data-total>
        {money(cart.totals.totalMinor, currency)}
      </dd>
      {cart.totals.pricesIncludeTax && cart.totals.taxMinor > 0 && (
        <>
          <dt className="text-muted-foreground">Includes tax</dt>
          <dd className="text-right tabular-nums text-muted-foreground">
            {money(cart.totals.taxMinor, currency)}
          </dd>
        </>
      )}
    </dl>
  )
}

function Buttons({ cart, actions }: { cart: Cart; actions: CartActions }) {
  const empty = cart.lines.length === 0
  if (actions.target) {
    return (
      <div className="grid grid-cols-2 gap-2">
        <Button
          size="touch"
          variant="outline"
          disabled={empty || actions.busy}
          onClick={actions.onAddToTab}
        >
          Add to tab
        </Button>
        <Button size="touch" disabled={actions.busy} onClick={actions.onCharge}>
          Charge tab
        </Button>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button
        size="touch"
        variant="outline"
        disabled={empty || actions.busy}
        onClick={actions.onOpenTab}
      >
        {actions.seat ? `Open at ${actions.seat}` : 'Open tab'}
      </Button>
      <Button size="touch" disabled={empty || actions.busy} onClick={actions.onCharge}>
        Charge
      </Button>
    </div>
  )
}

/** The cart as a column beside the items (landscape tablets and wider). */
export function CartColumn({
  cart,
  index,
  actions,
}: {
  cart: Cart
  index: CatalogIndex
  actions: CartActions
}) {
  return (
    <aside
      aria-label="Current order"
      className="flex min-h-0 w-[22rem] shrink-0 flex-col border-l bg-card xl:w-96"
    >
      <div className="flex flex-col gap-2 p-3 pb-0">
        <h2 className="font-heading text-lg font-semibold">Current order</h2>
        <Target actions={actions} currency={index.currency} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3">
        <Lines cart={cart} index={index} />
      </div>
      <div className="flex flex-col gap-3 border-t p-3">
        <Totals cart={cart} currency={index.currency} />
        <Buttons cart={cart} actions={actions} />
      </div>
    </aside>
  )
}

/**
 * Phones and portrait tablets: a bar at the bottom with the count, the total and Charge. The
 * rest of the bar opens the full cart.
 */
export function CartBar({
  cart,
  index,
  actions,
  bump,
  onOpen,
}: {
  cart: Cart
  index: CatalogIndex
  actions: CartActions
  bump: number
  onOpen: () => void
}) {
  const label =
    actions.target?.tabName ??
    (actions.target ? `Order ${actions.target.number}` : actions.seat ? `At ${actions.seat}` : null)
  return (
    <div className="flex items-center gap-2 border-t bg-card p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <button
        type="button"
        onClick={onOpen}
        aria-label="Show the order"
        className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <span
          key={bump}
          className="flex size-9 shrink-0 animate-[cart-bump_300ms_ease-out] items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground tabular-nums"
        >
          {cart.count}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-muted-foreground">
            {label ? `${label} · ` : ''}
            {cart.count === 1 ? '1 item' : `${cart.count} items`}
          </span>
          <span className="block text-lg font-semibold tabular-nums" data-total>
            {money(cart.totals.totalMinor, index.currency)}
          </span>
        </span>
      </button>
      <Button
        size="touch"
        className="px-6"
        disabled={(cart.lines.length === 0 && !actions.target) || actions.busy}
        onClick={actions.onCharge}
      >
        {actions.target ? 'Charge tab' : 'Charge'}
      </Button>
    </div>
  )
}

/** The full cart, opened from the bar. */
export function CartSheetBody({
  cart,
  index,
  actions,
}: {
  cart: Cart
  index: CatalogIndex
  actions: CartActions
}) {
  return (
    <div className="flex flex-col gap-3">
      <Target actions={actions} currency={index.currency} />
      <Lines cart={cart} index={index} />
    </div>
  )
}

export function CartSheetFooter({
  cart,
  index,
  actions,
}: {
  cart: Cart
  index: CatalogIndex
  actions: CartActions
}) {
  return (
    <div className="flex flex-col gap-3">
      <Totals cart={cart} currency={index.currency} />
      <Buttons cart={cart} actions={actions} />
    </div>
  )
}
