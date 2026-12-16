import type { ShopMenu, ShopOrder } from '@talajs/contracts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type ShopApi, ShopError } from './api'
import {
  addLine,
  type CartLine,
  cartCount,
  cartTotal,
  choiceProblem,
  MAX_QUANTITY,
  money,
  setQuantity,
} from './cart'

type Item = ShopMenu['items'][number]
type View = 'menu' | 'item' | 'cart' | 'details' | 'status'

interface Saved {
  cart: CartLine[]
  /** The last order placed here, to follow it. */
  orderToken: string | null
  contact: { email: string; name: string; phone: string }
}

const EMPTY: Saved = { cart: [], orderToken: null, contact: { email: '', name: '', phone: '' } }

function load(storageKey: string): Saved {
  try {
    const raw = localStorage.getItem(storageKey)
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<Saved>) } : EMPTY
  } catch {
    return EMPTY
  }
}

const uuidv7 = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const ms = Date.now()
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(ms / 2 ** (8 * (5 - i))) % 256
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const timeIn = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone }).format(new Date(iso))

const BagIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="26"
    height="26"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M6 7h12l1 13H5L6 7Z" />
    <path d="M9 7a3 3 0 0 1 6 0" />
  </svg>
)

export function Shop({
  api,
  store,
  storageKey,
}: {
  api: ShopApi
  store: string
  storageKey: string
}) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<Saved>(() => load(storageKey))
  const [menu, setMenu] = useState<ShopMenu | null>(null)
  const [menuError, setMenuError] = useState<string | null>(null)
  const [view, setView] = useState<View>(saved.orderToken ? 'status' : 'menu')
  const [picked, setPicked] = useState<Item | null>(null)
  const [jiggle, setJiggle] = useState(false)

  const save = useCallback(
    (patch: Partial<Saved>) =>
      setSaved((current) => {
        const next = { ...current, ...patch }
        try {
          localStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          // Private browsing: the cart lasts as long as the page.
        }
        return next
      }),
    [storageKey],
  )

  const loadMenu = useCallback(() => {
    setMenuError(null)
    api.menu(store).then(setMenu, (e: Error) => setMenuError(e.message))
  }, [api, store])
  useEffect(() => {
    if (open && !menu) loadMenu()
  }, [open, menu, loadMenu])

  // A jiggle a little after the page loads, then every few seconds while the cart has something.
  const count = cartCount(saved.cart)
  useEffect(() => {
    const kick = () => {
      setJiggle(true)
      setTimeout(() => setJiggle(false), 900)
    }
    const first = setTimeout(kick, 1500)
    const again = count > 0 && !open ? setInterval(kick, 8000) : null
    return () => {
      clearTimeout(first)
      if (again) clearInterval(again)
    }
  }, [count, open])

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const pick = (item: Item) => {
    const groups = item.modifierGroupIds.length
    if (item.variants.length === 1 && groups === 0) {
      const v = item.variants[0]
      if (!v) return
      save({
        cart: addLine(saved.cart, {
          itemId: item.id,
          variantId: v.id,
          name: item.name,
          variantName: null,
          modifierIds: [],
          modifierNames: [],
          unitMinor: v.priceMinor,
          quantity: 1,
        }),
      })
      return
    }
    setPicked(item)
    setView('item')
  }

  return (
    <div class="tala-shop">
      <button
        type="button"
        class={`bag${jiggle ? ' jiggle' : ''}`}
        aria-label={
          count > 0 ? `Your order, ${count} item${count === 1 ? '' : 's'}` : 'Order online'
        }
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <BagIcon />
        {count > 0 && <span class="badge">{count}</span>}
      </button>
      {open && (
        <div class="panel" role="dialog" aria-label="Order online">
          <header>
            {view !== 'menu' && view !== 'status' && (
              <button
                type="button"
                class="icon"
                aria-label="Back"
                onClick={() => setView(view === 'details' ? 'cart' : 'menu')}
              >
                ←
              </button>
            )}
            <strong>{menu?.store.name ?? 'Order online'}</strong>
            <button type="button" class="icon" aria-label="Close" onClick={() => setOpen(false)}>
              ✕
            </button>
          </header>
          <div class="body">
            {view === 'status' && saved.orderToken ? (
              <Status
                api={api}
                token={saved.orderToken}
                onNew={() => {
                  save({ orderToken: null })
                  setMenu(null)
                  setView('menu')
                }}
              />
            ) : menuError ? (
              <div class="empty">
                <p>{menuError}</p>
                <button type="button" class="secondary" onClick={loadMenu}>
                  Try again
                </button>
              </div>
            ) : !menu ? (
              <p class="empty">Loading the menu…</p>
            ) : view === 'item' && picked ? (
              <ItemOptions
                item={picked}
                menu={menu}
                onAdd={(line) => {
                  save({ cart: addLine(saved.cart, line) })
                  setView('menu')
                }}
              />
            ) : view === 'cart' ? (
              <Cart
                menu={menu}
                cart={saved.cart}
                onChange={(cart) => save({ cart })}
                onCheckout={() => setView('details')}
              />
            ) : view === 'details' ? (
              <Details
                api={api}
                menu={menu}
                saved={saved}
                onContact={(contact) => save({ contact })}
                onCart={(cart) => save({ cart })}
                onPlaced={(order) => {
                  save({ cart: [], orderToken: order.statusToken })
                  setView('status')
                }}
                onMenu={() => {
                  setMenu(null)
                  setView('cart')
                }}
              />
            ) : (
              <Menu menu={menu} onPick={pick} />
            )}
          </div>
          {view === 'menu' && menu && count > 0 && (
            <footer>
              <button type="button" class="primary" onClick={() => setView('cart')}>
                View order · {count} · {money(cartTotal(saved.cart), menu.store.currency)}
              </button>
            </footer>
          )}
        </div>
      )}
    </div>
  )
}

function Menu({ menu, onPick }: { menu: ShopMenu; onPick: (item: Item) => void }) {
  const [category, setCategory] = useState<string | null>(null)
  const used = menu.categories.filter((c) => menu.items.some((i) => i.categoryIds.includes(c.id)))
  const items = category ? menu.items.filter((i) => i.categoryIds.includes(category)) : menu.items
  return (
    <>
      {!menu.accepting && <p class="notice">{menu.message}</p>}
      {used.length > 1 && (
        <div class="chips" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={category === null}
            onClick={() => setCategory(null)}
          >
            All
          </button>
          {used.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      {items.length === 0 ? (
        <p class="empty">Nothing on the menu here yet.</p>
      ) : (
        <ul class="items">
          {items.map((item) => {
            const prices = item.variants.map((v) => v.priceMinor)
            const from = Math.min(...prices)
            return (
              <li key={item.id}>
                <button type="button" disabled={!menu.accepting} onClick={() => onPick(item)}>
                  {item.image ? (
                    <img src={item.image.url} alt={item.image.alt ?? ''} loading="lazy" />
                  ) : (
                    <span class="placeholder" aria-hidden="true" />
                  )}
                  <span class="text">
                    <span class="name">{item.name}</span>
                    {item.description && <span class="muted">{item.description}</span>}
                  </span>
                  <span class="price">
                    {prices.length > 1 && new Set(prices).size > 1 ? 'from ' : ''}
                    {money(from, menu.store.currency)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

function ItemOptions({
  item,
  menu,
  onAdd,
}: {
  item: Item
  menu: ShopMenu
  onAdd: (line: Omit<CartLine, 'key'>) => void
}) {
  const [variantId, setVariantId] = useState(item.variants[0]?.id ?? '')
  const [chosen, setChosen] = useState<Record<string, string[]>>({})
  const [quantity, setQty] = useState(1)
  const [tried, setTried] = useState(false)
  const groups = item.modifierGroupIds
    .map((id) => menu.modifierGroups.find((g) => g.id === id))
    .filter((g): g is ShopMenu['modifierGroups'][number] => !!g)
  const variant = item.variants.find((v) => v.id === variantId)
  const modifiers = groups.flatMap((g) => g.modifiers.filter((m) => chosen[g.id]?.includes(m.id)))
  const unit = (variant?.priceMinor ?? 0) + modifiers.reduce((s, m) => s + m.priceDeltaMinor, 0)
  const problem = choiceProblem(groups, chosen)
  const cur = menu.store.currency
  const toggle = (g: (typeof groups)[number], id: string) => {
    const current = chosen[g.id] ?? []
    const next =
      g.maxSelect === 1
        ? current.includes(id) && g.minSelect === 0
          ? []
          : [id]
        : current.includes(id)
          ? current.filter((x) => x !== id)
          : current.length < g.maxSelect
            ? [...current, id]
            : current
    setChosen({ ...chosen, [g.id]: next })
  }
  return (
    <form
      class="options"
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (problem || !variant) return
        onAdd({
          itemId: item.id,
          variantId: variant.id,
          name: item.name,
          variantName: item.variants.length > 1 ? variant.name : null,
          modifierIds: modifiers.map((m) => m.id),
          modifierNames: modifiers.map((m) => m.name),
          unitMinor: unit,
          quantity,
        })
      }}
    >
      {item.image && <img class="hero" src={item.image.url} alt={item.image.alt ?? ''} />}
      <h2>{item.name}</h2>
      {item.description && <p class="muted">{item.description}</p>}
      {item.variants.length > 1 && (
        <fieldset>
          <legend>Size</legend>
          {item.variants.map((v) => (
            <label key={v.id} class="choice">
              <input
                type="radio"
                name="variant"
                checked={v.id === variantId}
                onChange={() => setVariantId(v.id)}
              />
              <span>{v.name}</span>
              <span class="muted">{money(v.priceMinor, cur)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {groups.map((g) => (
        <fieldset key={g.id}>
          <legend>
            {g.name}
            <span class="muted">
              {g.minSelect > 0 ? ' · Required' : ''}
              {g.maxSelect > 1 ? ` · Up to ${g.maxSelect}` : ''}
            </span>
          </legend>
          {g.modifiers.map((m) => (
            <label key={m.id} class="choice">
              <input
                type={g.maxSelect === 1 ? 'radio' : 'checkbox'}
                name={g.id}
                checked={chosen[g.id]?.includes(m.id) ?? false}
                onClick={() => toggle(g, m.id)}
                onChange={() => {}}
              />
              <span>{m.name}</span>
              {m.priceDeltaMinor !== 0 && (
                <span class="muted">
                  {m.priceDeltaMinor > 0 ? '+' : '−'}
                  {money(Math.abs(m.priceDeltaMinor), cur)}
                </span>
              )}
            </label>
          ))}
        </fieldset>
      ))}
      <div class="qty">
        <button
          type="button"
          class="icon"
          aria-label="One less"
          onClick={() => setQty(Math.max(1, quantity - 1))}
        >
          −
        </button>
        <span aria-live="polite">{quantity}</span>
        <button
          type="button"
          class="icon"
          aria-label="One more"
          onClick={() => setQty(Math.min(MAX_QUANTITY, quantity + 1))}
        >
          +
        </button>
      </div>
      {tried && problem && <p class="error">{problem}</p>}
      <button type="submit" class="primary">
        Add · {money(unit * quantity, cur)}
      </button>
    </form>
  )
}

function Cart({
  menu,
  cart,
  onChange,
  onCheckout,
}: {
  menu: ShopMenu
  cart: CartLine[]
  onChange: (cart: CartLine[]) => void
  onCheckout: () => void
}) {
  const cur = menu.store.currency
  if (cart.length === 0)
    return <p class="empty">Your order is empty. Pick something from the menu.</p>
  return (
    <>
      <ul class="lines">
        {cart.map((l) => (
          <li key={l.key}>
            <span class="text">
              <span class="name">
                {l.name}
                {l.variantName ? ` (${l.variantName})` : ''}
              </span>
              {l.modifierNames.length > 0 && (
                <span class="muted">{l.modifierNames.join(', ')}</span>
              )}
            </span>
            <span class="qty small">
              <button
                type="button"
                class="icon"
                aria-label={`One less ${l.name}`}
                onClick={() => onChange(setQuantity(cart, l.key, l.quantity - 1))}
              >
                −
              </button>
              <span>{l.quantity}</span>
              <button
                type="button"
                class="icon"
                aria-label={`One more ${l.name}`}
                onClick={() => onChange(setQuantity(cart, l.key, l.quantity + 1))}
              >
                +
              </button>
            </span>
            <span class="price">{money(l.unitMinor * l.quantity, cur)}</span>
          </li>
        ))}
      </ul>
      <p class="total">
        <span>{menu.store.pricesIncludeTax ? 'Total' : 'Subtotal'}</span>
        <span>{money(cartTotal(cart), cur)}</span>
      </p>
      {!menu.store.pricesIncludeTax && <p class="muted">Tax is added at checkout.</p>}
      {!menu.accepting && <p class="notice">{menu.message}</p>}
      <button type="button" class="primary" disabled={!menu.accepting} onClick={onCheckout}>
        Continue
      </button>
    </>
  )
}

function Details({
  api,
  menu,
  saved,
  onContact,
  onCart,
  onPlaced,
  onMenu,
}: {
  api: ShopApi
  menu: ShopMenu
  saved: Saved
  onContact: (contact: Saved['contact']) => void
  onCart: (cart: CartLine[]) => void
  onPlaced: (order: ShopOrder) => void
  onMenu: () => void
}) {
  const [contact, setContact] = useState(saved.contact)
  const [optIn, setOptIn] = useState(false)
  const [pickup, setPickup] = useState<string>(menu.asap ? 'asap' : (menu.slots[0] ?? ''))
  const [error, setError] = useState<ShopError | null>(null)
  const [placing, setPlacing] = useState(false)
  // One id per attempt, so a retried request answers the same order.
  const orderId = useRef(uuidv7())
  const tz = menu.store.timezone
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim())
  const field = (k: keyof Saved['contact']) => (e: Event) =>
    setContact({ ...contact, [k]: (e.target as HTMLInputElement).value })

  const place = async (e: Event) => {
    e.preventDefault()
    if (!emailOk || !pickup) return
    setError(null)
    setPlacing(true)
    onContact(contact)
    try {
      const order = await api.place({
        id: orderId.current,
        storeId: menu.store.id,
        lines: saved.cart.map((l) => ({
          variantId: l.variantId,
          quantity: l.quantity,
          modifierIds: l.modifierIds,
        })),
        contact: {
          email: contact.email.trim(),
          ...(contact.name.trim() ? { name: contact.name.trim() } : {}),
          ...(contact.phone.trim() ? { phone: contact.phone.trim() } : {}),
        },
        pickupAt: pickup === 'asap' ? null : pickup,
        marketingOptIn: optIn,
      })
      onPlaced(order)
    } catch (err) {
      orderId.current = uuidv7()
      setError(err instanceof ShopError ? err : new ShopError(String(err), 'internal_error', 0))
    } finally {
      setPlacing(false)
    }
  }

  const badIndex =
    error?.code === 'item_unavailable' || error?.code === 'insufficient_stock'
      ? ((error.details as { index?: number } | undefined)?.index ?? null)
      : null
  const badLine = badIndex === null ? undefined : saved.cart[badIndex]

  return (
    <form class="details" onSubmit={place}>
      <label class="field">
        <span>Email</span>
        <input
          type="email"
          required
          autoComplete="email"
          value={contact.email}
          onInput={field('email')}
          placeholder="you@example.com"
        />
        <span class="muted">We'll email you a link to pay and follow your order.</span>
      </label>
      <label class="field">
        <span>Name (for pickup)</span>
        <input autoComplete="name" value={contact.name} onInput={field('name')} />
      </label>
      <label class="field">
        <span>Phone (optional)</span>
        <input type="tel" autoComplete="tel" value={contact.phone} onInput={field('phone')} />
      </label>
      <fieldset>
        <legend>Pickup</legend>
        {menu.asap && (
          <label class="choice">
            <input
              type="radio"
              name="pickup"
              checked={pickup === 'asap'}
              onChange={() => setPickup('asap')}
            />
            <span>As soon as possible (about {menu.prepMinutes} min after you pay)</span>
          </label>
        )}
        {menu.slots.length > 0 && (
          <label class="choice">
            <input
              type="radio"
              name="pickup"
              checked={pickup !== 'asap'}
              onChange={() => setPickup(menu.slots[0] ?? '')}
            />
            <span>Later today</span>
            <select
              aria-label="Pickup time"
              value={pickup === 'asap' ? '' : pickup}
              onChange={(e) => setPickup((e.target as HTMLSelectElement).value)}
            >
              {pickup === 'asap' && <option value="">Choose a time</option>}
              {menu.slots.map((s) => (
                <option key={s} value={s}>
                  {timeIn(s, tz)}
                </option>
              ))}
            </select>
          </label>
        )}
      </fieldset>
      <label class="choice">
        <input type="checkbox" checked={optIn} onChange={() => setOptIn(!optIn)} />
        <span>Send me news and offers</span>
      </label>
      {error && (
        <div class="error">
          <p>{error.message}</p>
          {badLine && (
            <button
              type="button"
              class="secondary"
              onClick={() => {
                onCart(saved.cart.filter((_, i) => i !== badIndex))
                setError(null)
              }}
            >
              Remove {badLine.name}
            </button>
          )}
          {error.code === 'validation_error' &&
            (error.details as { path?: string[] } | undefined)?.path?.[0] === 'pickupAt' && (
              <button type="button" class="secondary" onClick={onMenu}>
                See the times again
              </button>
            )}
        </div>
      )}
      <button
        type="submit"
        class="primary"
        disabled={!emailOk || !pickup || placing || saved.cart.length === 0}
      >
        {placing ? 'Placing your order…' : 'Place order and pay'}
      </button>
      <p class="muted">Your order is confirmed once it's paid.</p>
    </form>
  )
}

const POLL: Partial<Record<ShopOrder['fulfillment'], number>> = {
  AWAITING_PAYMENT: 5000,
  PAID: 10_000,
  READY: 30_000,
}

function Status({ api, token, onNew }: { api: ShopApi; token: string; onNew: () => void }) {
  const [order, setOrder] = useState<ShopOrder | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paying, setPaying] = useState<string | null>(null)

  const refresh = useCallback(
    () =>
      api.order(token).then(
        (o) => {
          setOrder(o)
          setError(null)
        },
        (e: ShopError) => setError(e.status === 404 ? 'gone' : e.message),
      ),
    [api, token],
  )
  useEffect(() => {
    void refresh()
  }, [refresh])
  const every = order ? POLL[order.fulfillment] : undefined
  useEffect(() => {
    if (!every) return
    const timer = setInterval(() => void refresh(), every)
    return () => clearInterval(timer)
  }, [every, refresh])

  const pay = async (provider: string) => {
    // Opened now, while the tap still counts, so pop-up blockers allow it.
    const tab = window.open('', '_blank')
    setPaying(provider)
    try {
      const r = await api.pay(token, provider)
      setOrder(r.order)
      if (r.checkoutUrl) {
        const url = `${r.checkoutUrl}#order=${token}`
        if (tab) tab.location.href = url
        else window.location.assign(url)
      } else tab?.close()
    } catch (e) {
      tab?.close()
      setError((e as Error).message)
    } finally {
      setPaying(null)
    }
  }

  const headline = useMemo(() => {
    if (!order) return ''
    return {
      AWAITING_PAYMENT: 'Pay to confirm your order',
      PAID: "We've got your order",
      READY: 'Ready for pickup',
      PICKED_UP: 'Picked up. Enjoy!',
      CANCELED: 'This order was canceled',
    }[order.fulfillment]
  }, [order])

  if (error === 'gone') {
    return (
      <div class="empty">
        <p>We couldn't find your last order.</p>
        <button type="button" class="primary" onClick={onNew}>
          Start a new order
        </button>
      </div>
    )
  }
  if (!order) return <p class="empty">{error ?? 'Loading your order…'}</p>
  const tz = order.store.timezone
  const cur = order.currency
  const done = order.fulfillment === 'PICKED_UP' || order.fulfillment === 'CANCELED'
  return (
    <div class="status">
      <p class="muted">Order {order.number}</p>
      <h2>{headline}</h2>
      {order.fulfillment === 'AWAITING_PAYMENT' && (
        <p>
          Pay by {timeIn(order.paymentDueAt, tz)}, or it will be canceled. We also emailed you the
          link.
        </p>
      )}
      {(order.fulfillment === 'AWAITING_PAYMENT' || order.fulfillment === 'PAID') && (
        <p class="muted">
          {order.pickupAt
            ? `Pickup at ${timeIn(order.pickupAt, tz)}`
            : 'Pickup as soon as it’s ready'}
        </p>
      )}
      {order.fulfillment === 'READY' && <p>Come to the counter at {order.store.name}.</p>}
      {order.fulfillment === 'CANCELED' && (
        <p>
          {order.canceledReason ? `${order.canceledReason} ` : ''}
          {order.paidAt ? 'Your payment is being refunded.' : "You weren't charged."}
        </p>
      )}
      {order.fulfillment === 'AWAITING_PAYMENT' && (
        <div class="pay">
          {order.checkoutUrl && (
            <a
              class="primary"
              href={`${order.checkoutUrl}#order=${token}`}
              target="_blank"
              rel="noopener"
            >
              Continue paying
            </a>
          )}
          {order.payments.map((p) => (
            <button
              key={p.provider}
              type="button"
              class={order.checkoutUrl ? 'secondary' : 'primary'}
              disabled={paying !== null}
              onClick={() => pay(p.provider)}
            >
              {paying === p.provider
                ? 'Opening…'
                : order.checkoutUrl
                  ? `Start over with ${p.label}`
                  : `Pay ${money(order.balanceDueMinor, cur)} with ${p.label}`}
            </button>
          ))}
          {order.payments[0]?.hint && <p class="muted">{order.payments[0].hint}</p>}
          {error && <p class="error">{error}</p>}
        </div>
      )}
      <ul class="lines compact">
        {order.lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines have no id here and never reorder
          <li key={i}>
            <span class="text">
              <span>
                {l.quantity} × {l.name}
              </span>
              {l.modifiers.length > 0 && <span class="muted">{l.modifiers.join(', ')}</span>}
            </span>
            <span class="price">{money(l.totalMinor, cur)}</span>
          </li>
        ))}
      </ul>
      <p class="total">
        <span>Total</span>
        <span>{money(order.totalMinor, cur)}</span>
      </p>
      {done && (
        <button type="button" class="primary" onClick={onNew}>
          Start a new order
        </button>
      )}
    </div>
  )
}
