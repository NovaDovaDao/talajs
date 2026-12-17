import type { ShopCustomer, ShopMenu, ShopOrder, ShopPastOrder } from '@talajs/contracts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type ShopApi, ShopError, shopApi } from './api'
import {
  addLine,
  type CartLine,
  cartCount,
  cartTotal,
  choiceProblem,
  MAX_QUANTITY,
  money,
  pointsWorth,
  reorderLines,
  setQuantity,
  tipFor,
} from './cart'

type Item = ShopMenu['items'][number]
type View = 'menu' | 'item' | 'cart' | 'details' | 'status' | 'account'

interface Session {
  token: string
  email: string
}

interface Saved {
  cart: CartLine[]
  /** The last order placed here, to follow it. */
  orderToken: string | null
  contact: { email: string; name: string; phone: string }
  /** Signed in (docs/design/online-ordering-2.md §6). */
  session: Session | null
}

const EMPTY: Saved = {
  cart: [],
  orderToken: null,
  contact: { email: '', name: '', phone: '' },
  session: null,
}

/** `#tala-sign-in=123456&email=…`, from the link in a sign-in email. */
function signInFromUrl(): { code: string; email: string } | null {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const code = hash.get('tala-sign-in')
  const email = hash.get('email')
  if (!code || !email) return null
  hash.delete('tala-sign-in')
  hash.delete('email')
  const rest = hash.toString()
  history.replaceState(
    history.state,
    '',
    `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`,
  )
  return { code, email }
}

/** The channel's colors, as defaults the page's own `--tala-*` properties override. */
function themeStyle(theme: ShopMenu['channel']['theme'] | undefined) {
  if (!theme) return undefined
  const vars: Record<string, string> = {}
  if (theme.accent) vars['--tala-channel-accent'] = theme.accent
  if (theme.accentText) vars['--tala-channel-accent-text'] = theme.accentText
  if (theme.surface) vars['--tala-channel-surface'] = theme.surface
  if (theme.text) vars['--tala-channel-text'] = theme.text
  if (theme.radius !== undefined) vars['--tala-channel-radius'] = `${theme.radius}px`
  return vars
}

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
const dateIn = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso))
/** "10:30 AM" today, "Friday, December 18 at 10:30 AM" on another day. */
const whenIn = (iso: string, timeZone: string) => {
  if (dateIn(iso, timeZone) === dateIn(new Date().toISOString(), timeZone)) {
    return timeIn(iso, timeZone)
  }
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone,
  }).format(new Date(iso))
  return `${day} at ${timeIn(iso, timeZone)}`
}
/** "Today", "Tomorrow", "Friday, Dec 18" for a YYYY-MM-DD in the store's zone. */
function dayLabel(date: string, timeZone: string) {
  const today = dateIn(new Date().toISOString(), timeZone)
  if (date === today) return 'Today'
  const tomorrow = dateIn(new Date(Date.now() + 86_400_000).toISOString(), timeZone)
  if (date === tomorrow) return 'Tomorrow'
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`))
}

const PersonIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
  >
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
  </svg>
)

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
  apiBase,
  channelKey,
  store,
  storageKey,
}: {
  apiBase: string
  channelKey: string
  store: string
  storageKey: string
}) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<Saved>(() => load(storageKey))
  const token = useRef(saved.session?.token ?? null)
  token.current = saved.session?.token ?? null
  const api = useMemo(
    () => shopApi(apiBase, channelKey, () => token.current),
    [apiBase, channelKey],
  )
  const [menu, setMenu] = useState<ShopMenu | null>(null)
  const [menuError, setMenuError] = useState<string | null>(null)
  const [view, setView] = useState<View>(saved.orderToken ? 'status' : 'menu')
  const [picked, setPicked] = useState<Item | null>(null)
  const [jiggle, setJiggle] = useState(false)
  const [reorderNote, setReorderNote] = useState<string | null>(null)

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

  // A sign-in link from the email: sign in, and open the account.
  const [linkError, setLinkError] = useState<string | null>(null)
  useEffect(() => {
    const link = signInFromUrl()
    if (!link) return
    setOpen(true)
    setView('account')
    api.verify(link.email, link.code).then(
      (s) => save({ session: { token: s.token, email: s.customer.email } }),
      (e: Error) => setLinkError(e.message),
    )
  }, [api, save])

  // A session that has ended (signed out elsewhere, expired) is forgotten.
  const signedOut = useCallback(() => save({ session: null }), [save])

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
    <div class="tala-shop" style={themeStyle(menu?.channel.theme)}>
      <button
        type="button"
        class={`bag${jiggle ? ' jiggle' : ''}`}
        aria-label={
          count > 0 ? `Your order, ${count} item${count === 1 ? '' : 's'}` : 'Order online'
        }
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {menu?.channel.logoUrl ? (
          <img class="logo" src={menu.channel.logoUrl} alt="" />
        ) : (
          <BagIcon />
        )}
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
                onClick={() =>
                  setView(
                    view === 'details'
                      ? 'cart'
                      : view === 'account' && saved.orderToken
                        ? 'status'
                        : 'menu',
                  )
                }
              >
                ←
              </button>
            )}
            <strong>
              {menu
                ? `${menu.channel.name}${menu.channel.name === menu.store.name ? '' : ` · ${menu.store.name}`}`
                : 'Order online'}
            </strong>
            {menu?.accounts && view !== 'account' && (
              <button
                type="button"
                class="icon"
                aria-label={saved.session ? 'Your account' : 'Sign in'}
                onClick={() => setView('account')}
              >
                <PersonIcon />
              </button>
            )}
            <button type="button" class="icon" aria-label="Close" onClick={() => setOpen(false)}>
              ✕
            </button>
          </header>
          <div class="body">
            {view === 'account' ? (
              <Account
                api={api}
                menu={menu}
                session={saved.session}
                linkError={linkError}
                onSession={(session) => {
                  setLinkError(null)
                  save({ session })
                }}
                onSignedOut={signedOut}
                onReorder={(lines, skipped) => {
                  let cart = saved.cart
                  for (const l of lines) cart = addLine(cart, l)
                  save({ cart })
                  setView('cart')
                  setReorderNote(
                    skipped.length > 0 ? `Not on the menu now: ${skipped.join(', ')}.` : null,
                  )
                }}
              />
            ) : view === 'status' && saved.orderToken ? (
              <Status
                api={api}
                menu={menu}
                session={saved.session}
                token={saved.orderToken}
                onSignIn={() => setView('account')}
                onSignedOut={signedOut}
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
                note={reorderNote}
                cart={saved.cart}
                onChange={(cart) => save({ cart })}
                onCheckout={() => setView('details')}
              />
            ) : view === 'details' ? (
              <Details
                api={api}
                menu={menu}
                saved={saved}
                onSignedOut={signedOut}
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
  note,
  cart,
  onChange,
  onCheckout,
}: {
  menu: ShopMenu
  note: string | null
  cart: CartLine[]
  onChange: (cart: CartLine[]) => void
  onCheckout: () => void
}) {
  const cur = menu.store.currency
  if (cart.length === 0)
    return <p class="empty">Your order is empty. Pick something from the menu.</p>
  return (
    <>
      {note && <p class="notice">{note}</p>}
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
  onSignedOut,
  onContact,
  onCart,
  onPlaced,
  onMenu,
}: {
  api: ShopApi
  menu: ShopMenu
  saved: Saved
  onSignedOut: () => void
  onContact: (contact: Saved['contact']) => void
  onCart: (cart: CartLine[]) => void
  onPlaced: (order: ShopOrder) => void
  onMenu: () => void
}) {
  const [contact, setContact] = useState(saved.contact)
  const [optIn, setOptIn] = useState(false)
  const firstSlot = menu.days[0]?.slots[0] ?? ''
  const [pickup, setPickup] = useState<string>(menu.asap ? 'asap' : firstSlot)
  const [day, setDay] = useState(menu.days[0]?.date ?? '')
  const daySlots = menu.days.find((d) => d.date === day)?.slots ?? []
  const onlyToday =
    menu.days.length === 1 &&
    menu.days[0]?.date === dateIn(new Date().toISOString(), menu.store.timezone)
  // Signed in: the saved details fill in what's empty.
  useEffect(() => {
    if (!saved.session) return
    api.me().then(
      (me) =>
        setContact((c) => ({
          email: c.email || me.email,
          name: c.name || (me.name ?? ''),
          phone: c.phone || (me.phone ?? ''),
        })),
      (e: ShopError) => e.status === 401 && onSignedOut(),
    )
  }, [api, saved.session, onSignedOut])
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
        {menu.days.length > 0 && (
          <div class="choice later">
            <label>
              <input
                type="radio"
                name="pickup"
                checked={pickup !== 'asap'}
                onChange={() => setPickup(daySlots[0] ?? firstSlot)}
              />
              <span>{onlyToday ? 'Later today' : 'Later'}</span>
            </label>
            {!onlyToday && (
              <select
                aria-label="Pickup day"
                value={day}
                onChange={(e) => {
                  const next = (e.target as HTMLSelectElement).value
                  setDay(next)
                  setPickup(menu.days.find((d) => d.date === next)?.slots[0] ?? '')
                }}
              >
                {menu.days.map((d) => (
                  <option key={d.date} value={d.date}>
                    {dayLabel(d.date, tz)}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Pickup time"
              value={pickup === 'asap' ? '' : pickup}
              onChange={(e) => setPickup((e.target as HTMLSelectElement).value)}
            >
              {pickup === 'asap' && <option value="">Choose a time</option>}
              {daySlots.map((s) => (
                <option key={s} value={s}>
                  {timeIn(s, tz)}
                </option>
              ))}
            </select>
          </div>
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
        {placing ? 'Placing your order…' : 'Continue to payment'}
      </button>
      <p class="muted">Next, you can add {extras(menu)}. Your order is confirmed once it's paid.</p>
    </form>
  )
}

/** "a promo code, points or a tip": what the payment step offers. */
function extras(menu: ShopMenu) {
  const list = [
    'a promo code',
    ...(menu.loyalty ? ['points'] : []),
    ...(menu.tipPercents.length > 0 ? ['a tip'] : []),
  ]
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`
}

const POLL: Partial<Record<ShopOrder['fulfillment'], number>> = {
  AWAITING_PAYMENT: 5000,
  PAID: 10_000,
  READY: 30_000,
}

function Status({
  api,
  menu,
  session,
  token,
  onSignIn,
  onSignedOut,
  onNew,
}: {
  api: ShopApi
  menu: ShopMenu | null
  session: Session | null
  token: string
  onSignIn: () => void
  onSignedOut: () => void
  onNew: () => void
}) {
  const [order, setOrder] = useState<ShopOrder | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paying, setPaying] = useState<string | null>(null)
  /** The tip chosen, as a percentage; 0 for none. */
  const [tipPercent, setTipPercent] = useState(0)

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
      const r = await api.pay(token, provider, tipMinor)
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
  const awaiting = order.fulfillment === 'AWAITING_PAYMENT'
  const tipMinor =
    awaiting && order.tipPercents.includes(tipPercent) ? tipFor(order.totalMinor, tipPercent) : 0
  return (
    <div class="status">
      <p class="muted">Order {order.number}</p>
      <h2>{headline}</h2>
      {order.fulfillment === 'AWAITING_PAYMENT' && (
        <p>
          Pay by {whenIn(order.paymentDueAt, tz)}, or it will be canceled. We also emailed you the
          link.
        </p>
      )}
      {(order.fulfillment === 'AWAITING_PAYMENT' || order.fulfillment === 'PAID') && (
        <p class="muted">
          {order.pickupAt
            ? `Pickup ${dateIn(order.pickupAt, tz) === dateIn(new Date().toISOString(), tz) ? 'at ' : ''}${whenIn(order.pickupAt, tz)}`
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
      {awaiting && (
        <Extras
          api={api}
          menu={menu}
          session={session}
          order={order}
          onOrder={setOrder}
          onSignIn={onSignIn}
          onSignedOut={onSignedOut}
        />
      )}
      {awaiting && order.tipPercents.length > 0 && order.balanceDueMinor > 0 && (
        <fieldset class="tips">
          <legend>Add a tip</legend>
          <div class="chips">
            {[0, ...order.tipPercents].map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={tipPercent === p}
                onClick={() => setTipPercent(p)}
              >
                {p === 0 ? 'No tip' : `${p}% · ${money(tipFor(order.totalMinor, p), cur)}`}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {awaiting && (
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
                  : `Pay ${money(order.balanceDueMinor + tipMinor, cur)} with ${p.label}`}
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
      {order.discounts.map((d) => (
        <p key={d.id} class="total discount">
          <span>{d.kind === 'points' ? 'Points' : d.code ? `Code ${d.code}` : d.label}</span>
          <span>−{money(d.amountMinor, cur)}</span>
        </p>
      ))}
      <p class="total">
        <span>Total</span>
        <span>{money(order.totalMinor, cur)}</span>
      </p>
      {order.tipMinor > 0 && (
        <p class="total discount">
          <span>Tip</span>
          <span>{money(order.tipMinor, cur)}</span>
        </p>
      )}
      {done && (
        <button type="button" class="primary" onClick={onNew}>
          Start a new order
        </button>
      )}
    </div>
  )
}

/** Codes and points on an order waiting for payment. */
function Extras({
  api,
  menu,
  session,
  order,
  onOrder,
  onSignIn,
  onSignedOut,
}: {
  api: ShopApi
  menu: ShopMenu | null
  session: Session | null
  order: ShopOrder
  onOrder: (order: ShopOrder) => void
  onSignIn: () => void
  onSignedOut: () => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [me, setMe] = useState<ShopCustomer | null>(null)
  const cur = order.currency
  const removable = order.discounts.filter((d) => d.kind !== 'promotion')
  const pointsOn = !!menu?.loyalty
  const hasPoints = order.discounts.some((d) => d.kind === 'points')

  // The balance again after points are spent or given back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: discountMinor is the refetch trigger
  useEffect(() => {
    if (!session || !pointsOn) return
    api.me().then(setMe, (e: ShopError) => e.status === 401 && onSignedOut())
  }, [api, session, pointsOn, order.discountMinor, onSignedOut])

  const run = async (action: () => Promise<ShopOrder>) => {
    setBusy(true)
    setError(null)
    try {
      onOrder(await action())
      return true
    } catch (e) {
      setError((e as Error).message)
      if ((e as ShopError).status === 401) onSignedOut()
      return false
    } finally {
      setBusy(false)
    }
  }

  const worth =
    me?.points && menu?.loyalty ? pointsWorth(me.points, menu.loyalty.redemptionRate, cur) : 0
  const usable = Math.min(worth, order.balanceDueMinor)

  return (
    <div class="extras">
      {removable.length > 0 && (
        <ul class="applied">
          {removable.map((d) => (
            <li key={d.id}>
              <span>
                {d.kind === 'points' ? 'Points' : `Code ${d.code}`} · −{money(d.amountMinor, cur)}
              </span>
              <button
                type="button"
                class="link"
                disabled={busy}
                onClick={() => run(() => api.removeDiscount(order.statusToken, d.id))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        class="code"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!code.trim()) return
          if (await run(() => api.code(order.statusToken, code.trim()))) setCode('')
        }}
      >
        <input
          aria-label="Promo code"
          placeholder="Promo code"
          autoCapitalize="characters"
          value={code}
          onInput={(e) => setCode((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="secondary" disabled={busy || !code.trim()}>
          Apply
        </button>
      </form>
      {pointsOn &&
        !hasPoints &&
        (session ? (
          me &&
          (usable > 0 ? (
            <button
              type="button"
              class="secondary"
              disabled={busy}
              onClick={() => run(() => api.points(order.statusToken, usable))}
            >
              Use {me.points} points · −{money(usable, cur)}
            </button>
          ) : (
            <p class="muted">You have {me.points ?? 0} points. Not enough to use yet.</p>
          ))
        ) : (
          <button type="button" class="link" onClick={onSignIn}>
            Sign in to use your points
          </button>
        ))}
      {error && <p class="error">{error}</p>}
    </div>
  )
}

const PAST_STATE: Record<ShopPastOrder['fulfillment'], string> = {
  AWAITING_PAYMENT: 'Waiting for payment',
  PAID: 'Paid',
  READY: 'Ready for pickup',
  PICKED_UP: 'Picked up',
  CANCELED: 'Canceled',
}

/** Signing in with an emailed code; then their points, orders and "Order again". */
function Account({
  api,
  menu,
  session,
  linkError,
  onSession,
  onSignedOut,
  onReorder,
}: {
  api: ShopApi
  menu: ShopMenu | null
  session: Session | null
  linkError: string | null
  onSession: (session: Session) => void
  onSignedOut: () => void
  onReorder: (lines: Omit<CartLine, 'key'>[], skipped: string[]) => void
}) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(linkError)
  const [me, setMe] = useState<ShopCustomer | null>(null)
  const [orders, setOrders] = useState<ShopPastOrder[] | null>(null)
  useEffect(() => setError(linkError), [linkError])

  useEffect(() => {
    if (!session) return
    Promise.all([api.me(), api.myOrders()]).then(
      ([m, o]) => {
        setMe(m)
        setOrders(o.orders)
      },
      (e: ShopError) => (e.status === 401 ? onSignedOut() : setError(e.message)),
    )
  }, [api, session, onSignedOut])

  const attempt = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!session) {
    return sentTo ? (
      <form
        class="details"
        onSubmit={(e) => {
          e.preventDefault()
          void attempt(async () => {
            const s = await api.verify(sentTo, code.trim())
            onSession({ token: s.token, email: s.customer.email })
          })
        }}
      >
        <h2>Check your email</h2>
        <p>We sent a 6-digit code to {sentTo}. It works for 10 minutes.</p>
        <label class="field">
          <span>Code</span>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onInput={(e) => setCode((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
          />
        </label>
        {error && <p class="error">{error}</p>}
        <button type="submit" class="primary" disabled={busy || code.length !== 6}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <button type="button" class="link" onClick={() => setSentTo(null)}>
          Use another email
        </button>
      </form>
    ) : (
      <form
        class="details"
        onSubmit={(e) => {
          e.preventDefault()
          const to = email.trim()
          void attempt(async () => {
            await api.signIn(to)
            setSentTo(to)
          })
        }}
      >
        <h2>Sign in</h2>
        <p class="muted">
          See your orders, order again in a tap{menu?.loyalty ? ', and use your points' : ''}. We'll
          email you a code; no password.
        </p>
        <label class="field">
          <span>Email</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
          />
        </label>
        {error && <p class="error">{error}</p>}
        <button type="submit" class="primary" disabled={busy || !email.includes('@')}>
          {busy ? 'Sending…' : 'Email me a code'}
        </button>
      </form>
    )
  }

  return (
    <div class="account">
      <p class="muted">Signed in as {session.email}</p>
      {me && me.points !== null && (
        <p>
          <strong>{me.points} points</strong>
          {menu?.loyalty && me.points > 0
            ? ` · worth ${money(pointsWorth(me.points, menu.loyalty.redemptionRate, menu.store.currency), menu.store.currency)}`
            : ''}
        </p>
      )}
      <h2>Your orders</h2>
      {error && <p class="error">{error}</p>}
      {!orders ? (
        <p class="empty">Loading…</p>
      ) : orders.length === 0 ? (
        <p class="muted">No orders yet.</p>
      ) : (
        <ul class="lines past">
          {orders.map((o) => (
            <li key={o.statusToken}>
              <span class="text">
                <span class="name">
                  Order {o.number} · {money(o.totalMinor, o.currency)}
                </span>
                <span class="muted">{PAST_STATE[o.fulfillment]}</span>
                <span class="muted">
                  {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
                    new Date(o.placedAt),
                  )}{' '}
                  · {o.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')}
                </span>
              </span>
              {menu?.accepting && o.lines.length > 0 && (
                <button
                  type="button"
                  class="secondary"
                  onClick={() => {
                    const { lines, skipped } = reorderLines(menu, o.lines)
                    onReorder(lines, skipped)
                  }}
                >
                  Order again
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        class="link"
        disabled={busy}
        onClick={() =>
          void attempt(async () => {
            await api.signOut().catch(() => null)
            onSignedOut()
          })
        }
      >
        Sign out
      </button>
    </div>
  )
}
