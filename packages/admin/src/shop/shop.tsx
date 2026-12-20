import type { ShopCustomer, ShopMenu, ShopOrder, ShopPastOrder } from '@talajs/contracts'
import type { Translator } from '@talajs/contracts/i18n'
import { createContext } from 'preact'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type ShopApi, ShopError, shopApi } from './api'
import {
  addLine,
  type CartLine,
  cartCount,
  cartTotal,
  choiceProblem,
  MAX_QUANTITY,
  pointsWorth,
  reorderLines,
  setQuantity,
  tipFor,
} from './cart'
import { errorText, I18n, useT } from './i18n'
import { channelThemeVars } from './theme'

type Item = ShopMenu['items'][number]

/** How menu prices read (the `prices` attribute): `symbol` "$15.00", `plain` "15". */
export type PriceStyle = 'symbol' | 'plain'
const Prices = createContext<PriceStyle>('symbol')

/** A menu price in the shop's style. Totals and payments always keep the currency. */
function useMenuPrice() {
  const tr = useT()
  const style = useContext(Prices)
  return (amountMinor: number, currency: string) =>
    style === 'plain' ? tr.plainMoney(amountMinor, currency) : tr.money(amountMinor, currency)
}

/**
 * A phrase with an amount in it ("From $4.50"), the amount alone in tabular figures: some fonts
 * widen spaces under `tabular-nums`, so it never goes on a whole phrase.
 */
function Amount({ text, amount }: { text?: string; amount: string }) {
  const phrase = text ?? amount
  const at = phrase.indexOf(amount)
  if (at < 0) return <>{phrase}</>
  return (
    <>
      {phrase.slice(0, at)}
      <span class="num">{amount}</span>
      {phrase.slice(at + amount.length)}
    </>
  )
}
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

/** Today's YYYY-MM-DD in the store's zone (a key, never shown). */
const todayIn = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format()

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
  tr,
  locale,
  prices = 'symbol',
}: {
  apiBase: string
  channelKey: string
  store: string
  storageKey: string
  /** The page's language, in place: changing it keeps the bag and the view. */
  tr: Translator
  /** The language asked for (`lang`), sent with orders and sign-ins for their emails. */
  locale: string | null
  /** How menu prices read: with the currency (default) or plain, like a printed menu. */
  prices?: PriceStyle
}) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<Saved>(() => load(storageKey))
  const token = useRef(saved.session?.token ?? null)
  token.current = saved.session?.token ?? null
  const lang = useRef(locale)
  lang.current = locale
  const api = useMemo(
    () =>
      shopApi(
        apiBase,
        channelKey,
        () => token.current,
        () => lang.current,
      ),
    [apiBase, channelKey],
  )
  const [menu, setMenu] = useState<ShopMenu | null>(null)
  const [menuError, setMenuError] = useState<unknown>(null)
  const [view, setView] = useState<View>(saved.orderToken ? 'status' : 'menu')
  const [picked, setPicked] = useState<Item | null>(null)
  const [jiggle, setJiggle] = useState(false)
  const [skipped, setSkipped] = useState<string[]>([])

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
  const [linkError, setLinkError] = useState<unknown>(null)
  useEffect(() => {
    const link = signInFromUrl()
    if (!link) return
    setOpen(true)
    setView('account')
    api.verify(link.email, link.code).then(
      (s) => save({ session: { token: s.token, email: s.customer.email } }),
      (e: unknown) => setLinkError(e),
    )
  }, [api, save])

  // A session that has ended (signed out elsewhere, expired) is forgotten.
  const signedOut = useCallback(() => save({ session: null }), [save])

  const loadMenu = useCallback(() => {
    setMenuError(null)
    api.menu(store).then(setMenu, (e: unknown) => setMenuError(e))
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

  const logo = menu?.channel.logoUrl ?? null
  const logoShape = menu?.channel.theme.logoShape ?? 'contain'

  return (
    <I18n.Provider value={tr}>
      <Prices.Provider value={prices}>
        <div class="tala-shop" lang={tr.locale} style={channelThemeVars(menu?.channel.theme)}>
          <button
            type="button"
            part="bag"
            class={`bag${jiggle ? ' jiggle' : ''}${logo ? ` has-logo logo-${logoShape}` : ''}`}
            aria-label={count > 0 ? tr.t('bag.yourOrder', { count }) : tr.t('bag.orderOnline')}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {logo ? <img class="logo" part="bag-logo" src={logo} alt="" /> : <BagIcon />}
            {count > 0 && <span class="badge">{count}</span>}
          </button>
          {open && (
            <div class="panel" part="panel" role="dialog" aria-label={tr.t('bag.orderOnline')}>
              <header part="header">
                {view !== 'menu' && view !== 'status' && (
                  <button
                    type="button"
                    class="icon"
                    aria-label={tr.t('nav.back')}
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
                <strong part="title">{menu ? menu.channel.title : tr.t('bag.orderOnline')}</strong>
                {menu?.accounts && view !== 'account' && (
                  <button
                    type="button"
                    class="icon"
                    aria-label={saved.session ? tr.t('nav.account') : tr.t('nav.signIn')}
                    onClick={() => setView('account')}
                  >
                    <PersonIcon />
                  </button>
                )}
                <button
                  type="button"
                  class="icon"
                  part="close"
                  aria-label={tr.t('nav.close')}
                  onClick={() => setOpen(false)}
                >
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
                    onReorder={(lines, gone) => {
                      let cart = saved.cart
                      for (const l of lines) cart = addLine(cart, l)
                      save({ cart })
                      setView('cart')
                      setSkipped(gone)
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
                    <p>{errorText(tr, menuError)}</p>
                    <button type="button" class="secondary" part="button" onClick={loadMenu}>
                      {tr.t('common.tryAgain')}
                    </button>
                  </div>
                ) : !menu ? (
                  <p class="empty">{tr.t('menu.loading')}</p>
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
                    note={
                      skipped.length > 0
                        ? tr.t('menu.notOffered', { items: tr.list(skipped) })
                        : null
                    }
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
                  <button
                    type="button"
                    class="primary"
                    part="button button-primary"
                    onClick={() => setView('cart')}
                  >
                    {tr.t('menu.viewOrder', {
                      count,
                      total: tr.money(cartTotal(saved.cart), menu.store.currency),
                    })}
                  </button>
                </footer>
              )}
            </div>
          )}
        </div>
      </Prices.Provider>
    </I18n.Provider>
  )
}

/** Why the menu isn't taking orders, in the customer's language. */
const closedText = (tr: Translator, menu: ShopMenu) => tr.code(menu.messageCode) ?? menu.message

function Menu({ menu, onPick }: { menu: ShopMenu; onPick: (item: Item) => void }) {
  const tr = useT()
  const price = useMenuPrice()
  const [category, setCategory] = useState<string | null>(null)
  const used = menu.categories.filter((c) => menu.items.some((i) => i.categoryIds.includes(c.id)))
  const items = category ? menu.items.filter((i) => i.categoryIds.includes(category)) : menu.items
  // A picture box only when some items have pictures, so rows stay aligned; otherwise none.
  const pictures = items.some((i) => i.image)
  return (
    <>
      {!menu.accepting && (
        <p class="notice" part="notice">
          {closedText(tr, menu)}
        </p>
      )}
      {used.length > 1 && (
        <div class="chips" role="tablist">
          <button
            type="button"
            role="tab"
            part="category"
            aria-selected={category === null}
            onClick={() => setCategory(null)}
          >
            {tr.t('menu.all')}
          </button>
          {used.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              part="category"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      {items.length === 0 ? (
        <p class="empty">{tr.t('menu.empty')}</p>
      ) : (
        <ul class="items">
          {items.map((item) => {
            const prices = item.variants.map((v) => v.priceMinor)
            const from = price(Math.min(...prices), menu.store.currency)
            return (
              <li key={item.id}>
                <button
                  type="button"
                  part="item"
                  disabled={!menu.accepting}
                  onClick={() => onPick(item)}
                >
                  {item.image ? (
                    <img
                      part="item-image"
                      src={item.image.url}
                      alt={item.image.alt ?? ''}
                      loading="lazy"
                    />
                  ) : (
                    pictures && <span class="placeholder" part="item-image" aria-hidden="true" />
                  )}
                  <span class="text">
                    <span class="name" part="item-name">
                      {item.name}
                    </span>
                    {item.description && (
                      <span class="muted" part="item-description">
                        {item.description}
                      </span>
                    )}
                  </span>
                  <span class="price" part="price">
                    <Amount
                      amount={from}
                      {...(prices.length > 1 && new Set(prices).size > 1
                        ? { text: tr.t('menu.from', { price: from }) }
                        : {})}
                    />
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
  const tr = useT()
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
  const problem = choiceProblem(groups, chosen, tr)
  const cur = menu.store.currency
  const price = useMenuPrice()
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
      {item.image && (
        <img class="hero" part="item-image" src={item.image.url} alt={item.image.alt ?? ''} />
      )}
      <h2 part="item-name">{item.name}</h2>
      {item.description && (
        <p class="muted" part="item-description">
          {item.description}
        </p>
      )}
      {item.variants.length > 1 && (
        <fieldset>
          <legend>{tr.t('item.size')}</legend>
          {item.variants.map((v) => (
            <label key={v.id} class="choice">
              <input
                type="radio"
                name="variant"
                checked={v.id === variantId}
                onChange={() => setVariantId(v.id)}
              />
              <span>{v.name}</span>
              <span class="muted" part="price">
                <Amount amount={price(v.priceMinor, cur)} />
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {groups.map((g) => (
        <fieldset key={g.id}>
          <legend>
            {g.name}
            <span class="muted">
              {g.minSelect > 0 ? ` · ${tr.t('item.required')}` : ''}
              {g.maxSelect > 1 ? ` · ${tr.t('item.upTo', { max: g.maxSelect })}` : ''}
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
                <span class="muted" part="price">
                  {m.priceDeltaMinor > 0 ? '+' : '−'}
                  <Amount amount={price(Math.abs(m.priceDeltaMinor), cur)} />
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
          aria-label={tr.t('item.oneLess')}
          onClick={() => setQty(Math.max(1, quantity - 1))}
        >
          −
        </button>
        <span class="num" aria-live="polite">
          {quantity}
        </span>
        <button
          type="button"
          class="icon"
          aria-label={tr.t('item.oneMore')}
          onClick={() => setQty(Math.min(MAX_QUANTITY, quantity + 1))}
        >
          +
        </button>
      </div>
      {tried && problem && <p class="error">{problem}</p>}
      <button type="submit" class="primary" part="button button-primary">
        <Amount
          text={tr.t('item.add', { price: tr.money(unit * quantity, cur) })}
          amount={tr.money(unit * quantity, cur)}
        />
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
  const tr = useT()
  const cur = menu.store.currency
  if (cart.length === 0) return <p class="empty">{tr.t('cart.empty')}</p>
  return (
    <>
      {note && (
        <p class="notice" part="notice">
          {note}
        </p>
      )}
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
                aria-label={tr.t('cart.oneLessOf', { name: l.name })}
                onClick={() => onChange(setQuantity(cart, l.key, l.quantity - 1))}
              >
                −
              </button>
              <span class="num">{l.quantity}</span>
              <button
                type="button"
                class="icon"
                aria-label={tr.t('cart.oneMoreOf', { name: l.name })}
                onClick={() => onChange(setQuantity(cart, l.key, l.quantity + 1))}
              >
                +
              </button>
            </span>
            <span class="price" part="price">
              <Amount amount={tr.money(l.unitMinor * l.quantity, cur)} />
            </span>
          </li>
        ))}
      </ul>
      <p class="total">
        <span>{menu.store.pricesIncludeTax ? tr.t('common.total') : tr.t('cart.subtotal')}</span>
        <span class="num">{tr.money(cartTotal(cart), cur)}</span>
      </p>
      {!menu.store.pricesIncludeTax && <p class="muted">{tr.t('cart.taxLater')}</p>}
      {!menu.accepting && (
        <p class="notice" part="notice">
          {closedText(tr, menu)}
        </p>
      )}
      <button
        type="button"
        class="primary"
        part="button button-primary"
        disabled={!menu.accepting}
        onClick={onCheckout}
      >
        {tr.t('cart.continue')}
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
  const tr = useT()
  const [contact, setContact] = useState(saved.contact)
  const [optIn, setOptIn] = useState(false)
  const firstSlot = menu.days[0]?.slots[0] ?? ''
  const [pickup, setPickup] = useState<string>(menu.asap ? 'asap' : firstSlot)
  const [day, setDay] = useState(menu.days[0]?.date ?? '')
  const daySlots = menu.days.find((d) => d.date === day)?.slots ?? []
  const onlyToday = menu.days.length === 1 && menu.days[0]?.date === todayIn(menu.store.timezone)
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
        <span>{tr.t('details.email')}</span>
        <input
          part="input"
          type="email"
          required
          autoComplete="email"
          value={contact.email}
          onInput={field('email')}
          placeholder={tr.t('details.emailPlaceholder')}
        />
        <span class="muted">{tr.t('details.emailHint')}</span>
      </label>
      <label class="field">
        <span>{tr.t('details.name')}</span>
        <input part="input" autoComplete="name" value={contact.name} onInput={field('name')} />
      </label>
      <label class="field">
        <span>{tr.t('details.phone')}</span>
        <input
          part="input"
          type="tel"
          autoComplete="tel"
          value={contact.phone}
          onInput={field('phone')}
        />
      </label>
      <fieldset>
        <legend>{tr.t('details.pickup')}</legend>
        {menu.asap && (
          <label class="choice">
            <input
              type="radio"
              name="pickup"
              checked={pickup === 'asap'}
              onChange={() => setPickup('asap')}
            />
            <span>{tr.t('details.asap', { minutes: menu.prepMinutes })}</span>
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
              <span>{onlyToday ? tr.t('details.laterToday') : tr.t('details.later')}</span>
            </label>
            {!onlyToday && (
              <select
                aria-label={tr.t('details.pickupDay')}
                value={day}
                onChange={(e) => {
                  const next = (e.target as HTMLSelectElement).value
                  setDay(next)
                  setPickup(menu.days.find((d) => d.date === next)?.slots[0] ?? '')
                }}
              >
                {menu.days.map((d) => (
                  <option key={d.date} value={d.date}>
                    {tr.day(d.date, tz)}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label={tr.t('details.pickupTime')}
              value={pickup === 'asap' ? '' : pickup}
              onChange={(e) => setPickup((e.target as HTMLSelectElement).value)}
            >
              {pickup === 'asap' && <option value="">{tr.t('details.chooseTime')}</option>}
              {daySlots.map((s) => (
                <option key={s} value={s}>
                  {tr.time(s, tz)}
                </option>
              ))}
            </select>
          </div>
        )}
      </fieldset>
      <label class="choice">
        <input type="checkbox" checked={optIn} onChange={() => setOptIn(!optIn)} />
        <span>{tr.t('details.optIn')}</span>
      </label>
      {error && (
        <div class="error">
          <p>{errorText(tr, error)}</p>
          {badLine && (
            <button
              type="button"
              class="secondary"
              part="button"
              onClick={() => {
                onCart(saved.cart.filter((_, i) => i !== badIndex))
                setError(null)
              }}
            >
              {tr.t('details.remove', { name: badLine.name })}
            </button>
          )}
          {error.code === 'validation_error' &&
            (error.details as { path?: string[] } | undefined)?.path?.[0] === 'pickupAt' && (
              <button type="button" class="secondary" part="button" onClick={onMenu}>
                {tr.t('details.seeTimes')}
              </button>
            )}
        </div>
      )}
      <button
        type="submit"
        class="primary"
        part="button button-primary"
        disabled={!emailOk || !pickup || placing || saved.cart.length === 0}
      >
        {placing ? tr.t('details.placing') : tr.t('details.continue')}
      </button>
      <p class="muted">{tr.t('details.next', { extras: extras(tr, menu) })}</p>
    </form>
  )
}

/** "a promo code, points or a tip": what the payment step offers. */
function extras(tr: Translator, menu: ShopMenu) {
  const list = [
    tr.t('details.extraCode'),
    ...(menu.loyalty ? [tr.t('details.extraPoints')] : []),
    ...(menu.tipPercents.length > 0 ? [tr.t('details.extraTip')] : []),
  ]
  return tr.list(list, 'disjunction')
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
  const tr = useT()
  const [order, setOrder] = useState<ShopOrder | null>(null)
  const [gone, setGone] = useState(false)
  const [error, setError] = useState<unknown>(null)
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
        (e: ShopError) => (e.status === 404 ? setGone(true) : setError(e)),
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
      setError(e)
    } finally {
      setPaying(null)
    }
  }

  if (gone) {
    return (
      <div class="empty">
        <p>{tr.t('status.notFound')}</p>
        <button type="button" class="primary" part="button button-primary" onClick={onNew}>
          {tr.t('status.startNew')}
        </button>
      </div>
    )
  }
  if (!order) {
    return <p class="empty">{error ? errorText(tr, error) : tr.t('status.loading')}</p>
  }
  const tz = order.store.timezone
  const cur = order.currency
  const done = order.fulfillment === 'PICKED_UP' || order.fulfillment === 'CANCELED'
  const awaiting = order.fulfillment === 'AWAITING_PAYMENT'
  const tipMinor =
    awaiting && order.tipPercents.includes(tipPercent) ? tipFor(order.totalMinor, tipPercent) : 0
  return (
    <div class="status">
      <p class="muted">{tr.t('status.number', { number: order.number })}</p>
      <h2>{tr.t(`status.${order.fulfillment}`)}</h2>
      {order.fulfillment === 'AWAITING_PAYMENT' && (
        <p>{tr.t('status.payBy', { time: tr.when(order.paymentDueAt, tz) })}</p>
      )}
      {(order.fulfillment === 'AWAITING_PAYMENT' || order.fulfillment === 'PAID') && (
        <p class="muted">
          {order.pickupAt
            ? tr.isToday(order.pickupAt, tz)
              ? tr.t('status.pickupAt', { time: tr.time(order.pickupAt, tz) })
              : tr.t('status.pickupOn', { when: tr.when(order.pickupAt, tz) })
            : tr.t('status.pickupAsap')}
        </p>
      )}
      {order.fulfillment === 'READY' && (
        <p>{tr.t('status.counter', { store: order.store.name })}</p>
      )}
      {order.fulfillment === 'CANCELED' && (
        <p>
          {order.canceledReason ? `${order.canceledReason} ` : ''}
          {order.paidAt ? tr.t('status.refunding') : tr.t('status.notCharged')}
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
          <legend>{tr.t('status.tipTitle')}</legend>
          <div class="chips">
            {[0, ...order.tipPercents].map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={tipPercent === p}
                onClick={() => setTipPercent(p)}
              >
                {p === 0
                  ? tr.t('status.noTip')
                  : tr.t('status.tipPercent', {
                      percent: p,
                      amount: tr.money(tipFor(order.totalMinor, p), cur),
                    })}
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
              part="button button-primary"
              href={`${order.checkoutUrl}#order=${token}`}
              target="_blank"
              rel="noopener"
            >
              {tr.t('status.continuePaying')}
            </a>
          )}
          {order.payments.map((p) => (
            <button
              key={p.provider}
              type="button"
              class={order.checkoutUrl ? 'secondary' : 'primary'}
              part={order.checkoutUrl ? 'button' : 'button button-primary'}
              disabled={paying !== null}
              onClick={() => pay(p.provider)}
            >
              {paying === p.provider
                ? tr.t('status.opening')
                : order.checkoutUrl
                  ? tr.t('status.startOver', { method: p.label })
                  : tr.t('status.payWith', {
                      amount: tr.money(order.balanceDueMinor + tipMinor, cur),
                      method: p.label,
                    })}
            </button>
          ))}
          {order.payments[0]?.hint && <p class="muted">{order.payments[0].hint}</p>}
          {error ? <p class="error">{errorText(tr, error)}</p> : null}
        </div>
      )}
      <ul class="lines compact">
        {order.lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines have no id here and never reorder
          <li key={i}>
            <span class="text">
              <span>{tr.t('line.quantity', { quantity: l.quantity, name: l.name })}</span>
              {l.modifiers.length > 0 && <span class="muted">{l.modifiers.join(', ')}</span>}
            </span>
            <span class="price" part="price">
              <Amount amount={tr.money(l.totalMinor, cur)} />
            </span>
          </li>
        ))}
      </ul>
      {order.discounts.map((d) => (
        <p key={d.id} class="total discount">
          <span>
            {d.kind === 'points'
              ? tr.t('status.points')
              : d.code
                ? tr.t('status.code', { code: d.code })
                : d.label}
          </span>
          <span class="num">−{tr.money(d.amountMinor, cur)}</span>
        </p>
      ))}
      <p class="total">
        <span>{tr.t('common.total')}</span>
        <span class="num">{tr.money(order.totalMinor, cur)}</span>
      </p>
      {order.tipMinor > 0 && (
        <p class="total discount">
          <span>{tr.t('status.tip')}</span>
          <span class="num">{tr.money(order.tipMinor, cur)}</span>
        </p>
      )}
      {done && (
        <button type="button" class="primary" part="button button-primary" onClick={onNew}>
          {tr.t('status.startNew')}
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
  const tr = useT()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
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
      setError(e)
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
                {d.kind === 'points'
                  ? tr.t('status.points')
                  : tr.t('status.code', { code: d.code ?? '' })}{' '}
                · −{tr.money(d.amountMinor, cur)}
              </span>
              <button
                type="button"
                class="link"
                disabled={busy}
                onClick={() => run(() => api.removeDiscount(order.statusToken, d.id))}
              >
                {tr.t('extras.remove')}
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
          part="input"
          aria-label={tr.t('extras.promoCode')}
          placeholder={tr.t('extras.promoCode')}
          autoCapitalize="characters"
          value={code}
          onInput={(e) => setCode((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="secondary" part="button" disabled={busy || !code.trim()}>
          {tr.t('extras.apply')}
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
              part="button"
              disabled={busy}
              onClick={() => run(() => api.points(order.statusToken, usable))}
            >
              {tr.t('extras.usePoints', { points: me.points ?? 0, amount: tr.money(usable, cur) })}
            </button>
          ) : (
            <p class="muted">{tr.t('extras.notEnough', { points: me.points ?? 0 })}</p>
          ))
        ) : (
          <button type="button" class="link" onClick={onSignIn}>
            {tr.t('extras.signInForPoints')}
          </button>
        ))}
      {error ? <p class="error">{errorText(tr, error)}</p> : null}
    </div>
  )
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
  linkError: unknown
  onSession: (session: Session) => void
  onSignedOut: () => void
  onReorder: (lines: Omit<CartLine, 'key'>[], skipped: string[]) => void
}) {
  const tr = useT()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(linkError)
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
      (e: ShopError) => (e.status === 401 ? onSignedOut() : setError(e)),
    )
  }, [api, session, onSignedOut])

  const attempt = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const errorLine = error ? <p class="error">{errorText(tr, error)}</p> : null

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
        <h2>{tr.t('signIn.checkEmail')}</h2>
        <p>{tr.t('signIn.sent', { email: sentTo })}</p>
        <label class="field">
          <span>{tr.t('signIn.code')}</span>
          <input
            part="input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onInput={(e) => setCode((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
          />
        </label>
        {errorLine}
        <button
          type="submit"
          class="primary"
          part="button button-primary"
          disabled={busy || code.length !== 6}
        >
          {busy ? tr.t('signIn.signingIn') : tr.t('signIn.submit')}
        </button>
        <button type="button" class="link" onClick={() => setSentTo(null)}>
          {tr.t('signIn.otherEmail')}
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
        <h2>{tr.t('signIn.title')}</h2>
        <p class="muted">{tr.t('signIn.pitch', { points: !!menu?.loyalty })}</p>
        <label class="field">
          <span>{tr.t('details.email')}</span>
          <input
            part="input"
            type="email"
            required
            autoComplete="email"
            value={email}
            onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
          />
        </label>
        {errorLine}
        <button
          type="submit"
          class="primary"
          part="button button-primary"
          disabled={busy || !email.includes('@')}
        >
          {busy ? tr.t('signIn.sending') : tr.t('signIn.emailMe')}
        </button>
      </form>
    )
  }

  return (
    <div class="account">
      <p class="muted">{tr.t('account.signedInAs', { email: session.email })}</p>
      {me && me.points !== null && (
        <p>
          <strong>{tr.t('account.points', { count: me.points })}</strong>
          {menu?.loyalty && me.points > 0
            ? ` · ${tr.t('account.worth', {
                amount: tr.money(
                  pointsWorth(me.points, menu.loyalty.redemptionRate, menu.store.currency),
                  menu.store.currency,
                ),
              })}`
            : ''}
        </p>
      )}
      <h2>{tr.t('account.orders')}</h2>
      {errorLine}
      {!orders ? (
        <p class="empty">{tr.t('common.loading')}</p>
      ) : orders.length === 0 ? (
        <p class="muted">{tr.t('account.noOrders')}</p>
      ) : (
        <ul class="lines past">
          {orders.map((o) => (
            <li key={o.statusToken}>
              <span class="text">
                <span class="name">
                  {tr.t('account.order', {
                    number: o.number,
                    total: tr.money(o.totalMinor, o.currency),
                  })}
                </span>
                <span class="muted">{tr.t(`past.${o.fulfillment}`)}</span>
                <span class="muted">
                  {tr.date(o.placedAt)} ·{' '}
                  {tr.list(
                    o.lines.map((l) =>
                      tr.t('line.quantity', { quantity: l.quantity, name: l.name }),
                    ),
                  )}
                </span>
              </span>
              {menu?.accepting && o.lines.length > 0 && (
                <button
                  type="button"
                  class="secondary"
                  part="button"
                  onClick={() => {
                    const { lines, skipped } = reorderLines(menu, o.lines)
                    onReorder(lines, skipped)
                  }}
                >
                  {tr.t('account.again')}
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
        {tr.t('account.signOut')}
      </button>
    </div>
  )
}
