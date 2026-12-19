import type { FloorTable, Item, Order, OrderHeader, TaxProfile } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Coffee, Receipt } from 'lucide-react'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useCart, useCatalogIndex } from './cart'
import {
  type CartActions,
  CartBar,
  CartColumn,
  CartSheetBody,
  CartSheetFooter,
} from './components/cart'
import { FloorSheet, floorKey } from './components/floor-sheet'
import { ALL, Favourites, ItemFilters, ItemGrid } from './components/item-grid'
import { ItemSheet } from './components/item-sheet'
import { OnlineButton } from './components/online-sheet'
import { Panel } from './components/panel'
import { ReceiptSheet } from './components/receipt'
import { TabActions } from './components/tab-actions'
import { TabsSheet } from './components/tabs-sheet'
import { type Paid, TenderSheet } from './components/tender'
import type { ExtraTender, RegisterData } from './data'
import {
  cartDisplay,
  type DisplayChannel,
  type DisplayQr,
  type DisplayState,
  orderDisplay,
} from './display'
import { useMedia, WIDE } from './hooks/use-media'
import { money } from './money'

const FAVOURITES = 8
const FLASH_MS = 400
const UNDO_MS = 4000

export interface RegisterProps {
  data: RegisterData
  /** Left of the toolbar: usually the store's name. */
  title?: ReactNode
  /** Right of the toolbar: e.g. clock in/out, counter mode. */
  toolbar?: ReactNode
  /** Ways to pay that the host adds (online only, e.g. a QR checkout). */
  extraTenders?: ExtraTender[]
  /** Shown on the receipt, e.g. Print. */
  receiptActions?: (order: Order) => ReactNode
  /** Start by adding to this order (a tab), e.g. when coming from its page. */
  initialOrderId?: string | null
  /** A charge was closed with the order still open. */
  onOrderLeftOpen?: (order: Order) => void
  /** Lines were added to an existing order. */
  onLinesAdded?: (order: Order) => void
  /** Turns an error from `data` into a message. */
  errorMessage?: (error: unknown) => string
  /** The customer display, if one is open: it's sent the order as it's rung up and paid. */
  display?: DisplayChannel | null
}

const defaultMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Register notices go to the top, never over the total and Charge at the bottom. */
export const NOTICE = { position: 'top-center' } as const
const ADDED = 'register-added'

/**
 * The register: items, the cart, tabs, payment and the receipt, for phones up to landscape
 * tablets. On wide screens the cart is a column; on narrow ones a bar at the bottom keeps the
 * total and Charge in view. Reads and writes go through `data`.
 */
export function Register({
  data,
  title,
  toolbar,
  extraTenders = [],
  receiptActions,
  initialOrderId = null,
  onOrderLeftOpen,
  onLinesAdded,
  errorMessage = defaultMessage,
  display = null,
}: RegisterProps) {
  const client = useQueryClient()
  const wide = useMedia(WIDE)
  const catalog = useQuery({
    queryKey: ['register', data.key, 'catalog'],
    queryFn: () => data.loadCatalog(),
    staleTime: 30_000,
  })
  const favourites = useQuery({
    queryKey: ['register', data.key, 'favourites'],
    queryFn: () => data.loadFavourites?.() ?? Promise.resolve([]),
    enabled: !!data.loadFavourites,
    staleTime: 10 * 60_000,
  })
  const index = useCatalogIndex(catalog.data)
  const paymentTypes = useMemo(
    () =>
      (catalog.data?.paymentTypes ?? [])
        .filter((t) => !t.archivedAt)
        .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
    [catalog.data],
  )
  const cart = useCart(catalog.data, index)

  const [category, setCategory] = useState(ALL)
  const [search, setSearch] = useState('')
  const [picking, setPicking] = useState<Item | null>(null)
  const [flashing, setFlashing] = useState<string | null>(null)
  const [bump, setBump] = useState(0)
  const [cartOpen, setCartOpen] = useState(false)
  const [tabsOpen, setTabsOpen] = useState(false)
  const [naming, setNaming] = useState(false)
  const [tabName, setTabName] = useState('')
  const [target, setTarget] = useState<Order | null>(null)
  /** A free table picked on the floor: the next tab opens there. */
  const [seat, setSeat] = useState<FloorTable | null>(null)
  const [tabActions, setTabActions] = useState(false)
  const [charging, setCharging] = useState<Order | null>(null)
  const [buyer, setBuyer] = useState<TaxProfile | null>(null)
  const [receipt, setReceipt] = useState<Paid | null>(null)
  const [busy, setBusy] = useState(false)
  /** The order being paid as it stands now (after partial payments and discounts). */
  const [paying, setPaying] = useState<Order | null>(null)
  const [qr, setQr] = useState<DisplayQr | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const tabNameId = useId()

  const fail = (error: unknown) => toast.error(errorMessage(error), NOTICE)
  const refreshTabs = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['register', data.key, 'tabs'] }),
      client.invalidateQueries({ queryKey: floorKey(data) }),
    ])

  const failRef = useRef(fail)
  failRef.current = fail
  useEffect(() => {
    if (!initialOrderId) return
    data.loadOrder(initialOrderId).then(setTarget, (error) => failRef.current(error))
  }, [initialOrderId, data])

  const canMarkSoldOut = !!data.availability
  /** The item whose availability is being changed (long press, or a tap on a sold-out one). */
  const [onSale, setOnSale] = useState<Item | null>(null)
  const [savingSale, setSavingSale] = useState(false)
  const setAvailable = async (item: Item, available: boolean) => {
    if (!data.availability) return
    setSavingSale(true)
    try {
      await data.availability.set(item.id, available)
      await client.invalidateQueries({ queryKey: ['register', data.key, 'catalog'] })
      toast.success(available ? `${item.name} is back on sale` : `${item.name} is sold out`)
      setOnSale(null)
    } catch (error) {
      fail(error)
    } finally {
      setSavingSale(false)
    }
  }

  const items = useMemo(() => {
    const q = search.trim().toLowerCase()
    const shown = (catalog.data?.items ?? []).filter(
      (i) =>
        (index.sellable(i) || (canMarkSoldOut && index.soldOut(i))) &&
        (category === ALL || i.categoryIds.includes(category)) &&
        (!q || i.name.toLowerCase().includes(q)),
    )
    // Sold-out items last, to put back on sale; the rest in menu order.
    return [...shown.filter((i) => index.sellable(i)), ...shown.filter((i) => index.soldOut(i))]
  }, [catalog.data, index, category, search, canMarkSoldOut])
  const popular = useMemo(
    () =>
      [
        ...new Set([
          // Pinned by a manager first, then the best-sellers.
          ...(catalog.data?.items ?? []).filter((i) => index.pinned(i) && index.sellable(i)),
          ...(favourites.data ?? [])
            .map((id) => index.items.get(id) ?? index.itemOfVariant.get(id))
            .filter((i): i is Item => !!i && index.sellable(i)),
        ]),
      ].slice(0, FAVOURITES),
    [favourites.data, index, catalog.data],
  )

  const confirmAdded = (item: Item, undo: () => void) => {
    clearTimeout(flashTimer.current)
    setFlashing(item.id)
    flashTimer.current = setTimeout(() => setFlashing(null), FLASH_MS)
    setBump((n) => n + 1)
    toast(`Added ${item.name}`, {
      ...NOTICE,
      id: ADDED,
      duration: UNDO_MS,
      action: { label: 'Undo', onClick: undo },
      classNames: { actionButton: '!h-11 !min-w-16 !px-4 !text-sm' },
    })
  }

  const tap = (item: Item) => {
    if (index.soldOut(item)) {
      setOnSale(item)
      return
    }
    if (index.needsChoice(item) || index.groupsOf(item).length > 0) {
      setPicking(item)
      return
    }
    const variant = index.liveVariants(item)[0]
    if (!variant) return
    const undo = cart.add({
      itemId: item.id,
      variantId: variant.id,
      modifierIds: [],
      quantity: 1,
      note: '',
    })
    confirmAdded(item, undo)
  }

  const run = async (work: () => Promise<void>) => {
    toast.dismiss(ADDED)
    setBusy(true)
    try {
      await work()
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  const charge = () =>
    run(async () => {
      let order: Order
      if (target) {
        order =
          cart.lines.length > 0
            ? await data.addLines(target, cart.toInput())
            : await data.loadOrder(target.id)
        setTarget(null)
      } else {
        order = await data.openOrder({
          id: uuidv7(),
          lines: cart.toInput(),
          ...(seat ? { tableId: seat.id } : {}),
        })
        setSeat(null)
      }
      cart.clear()
      setCartOpen(false)
      void refreshTabs()
      if (order.balanceDueMinor <= 0) return finish({ order, changeMinor: 0 })
      setCharging(order)
    })

  const finish = async (paid: Paid) => {
    setCharging(null)
    try {
      const done = await data.complete(paid.order, buyer ? { taxProfileId: buyer.id } : undefined)
      setBuyer(null)
      setReceipt({ ...paid, order: done })
    } catch (error) {
      fail(error)
      onOrderLeftOpen?.(paid.order)
    }
    void refreshTabs()
  }

  const openTab = (at: FloorTable | null = null) =>
    run(async () => {
      const order = await data.openOrder({
        id: uuidv7(),
        lines: cart.toInput(),
        tabName: at ? at.name : tabName.trim(),
        ...(at ? { tableId: at.id } : {}),
      })
      setSeat(null)
      cart.clear()
      setNaming(false)
      setCartOpen(false)
      toast.success(`Tab "${order.tabName}" opened`, NOTICE)
      void refreshTabs()
    })

  const addToTab = () =>
    run(async () => {
      if (!target) return
      const order = await data.addLines(target, cart.toInput())
      cart.clear()
      setTarget(null)
      setCartOpen(false)
      toast.success(`Added to ${order.tabName ?? `order ${order.number}`}`, NOTICE)
      void refreshTabs()
      onLinesAdded?.(order)
    })

  const pickTab = (tab: Pick<OrderHeader, 'id'>) =>
    run(async () => {
      setTarget(await data.loadOrder(tab.id))
      setSeat(null)
      setTabsOpen(false)
    })

  const actions: CartActions = {
    target,
    onClearTarget: () => setTarget(null),
    onCharge: charge,
    onOpenTab: () => {
      if (seat) return void openTab(seat)
      setTabName('')
      setNaming(true)
    },
    onAddToTab: addToTab,
    busy,
    seat: seat?.name ?? null,
    onClearSeat: () => setSeat(null),
    ...(data.floor ? { onTabActions: () => setTabActions(true) } : {}),
  }

  const total = money(cart.totals.totalMinor, index.currency)

  // The customer display follows the register: the receipt, then a payment, then the cart.
  const store = catalog.data?.store
  const displayState = useMemo((): DisplayState | null => {
    if (!store) return null
    if (receipt) {
      return {
        kind: 'done',
        storeName: store.name,
        currency: receipt.order.currency,
        totalMinor: receipt.order.totalMinor,
        changeMinor: receipt.changeMinor,
      }
    }
    const order = charging ? (paying ?? charging) : null
    if (order) {
      return {
        kind: 'pay',
        ...orderDisplay(order, index, store),
        paidMinor: order.paidMinor,
        dueMinor: order.balanceDueMinor,
        qr,
      }
    }
    if (cart.lines.length > 0) return { kind: 'cart', ...cartDisplay(cart, index, store) }
    return { kind: 'idle', storeName: store.name }
  }, [store, receipt, charging, paying, qr, cart, index])
  // Sent only when it changes, or to a newly opened display.
  const sent = useRef<{ to: DisplayChannel | null; json: string }>({ to: null, json: '' })
  useEffect(() => {
    if (!display || !displayState) return
    const json = JSON.stringify(displayState)
    if (sent.current.to === display && sent.current.json === json) return
    sent.current = { to: display, json }
    display.send(displayState)
  }, [display, displayState])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">{title}</div>
        <Button variant="outline" className="h-11" onClick={() => setTabsOpen(true)}>
          <Receipt /> Tabs
        </Button>
        {data.online && <OnlineButton data={data} online={data.online} />}
        {toolbar}
      </div>
      <div className="flex min-h-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {catalog.isPending ? (
            <p className="p-6 text-center text-muted-foreground">Loading the menu…</p>
          ) : catalog.error ? (
            <div className="flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-destructive">{errorMessage(catalog.error)}</p>
              <Button variant="outline" onClick={() => catalog.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              <div className="p-3 pb-2">
                <ItemFilters
                  categories={catalog.data.categories}
                  category={category}
                  onCategory={setCategory}
                  search={search}
                  onSearch={setSearch}
                />
              </div>
              <div
                data-scroll="items"
                className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-3 pt-1"
              >
                {category === ALL && !search.trim() && (
                  <Favourites
                    items={popular}
                    index={index}
                    flashing={flashing}
                    onTap={tap}
                    onLongPress={canMarkSoldOut ? setOnSale : undefined}
                  />
                )}
                {items.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 p-6 text-center text-muted-foreground">
                    <Coffee className="size-8" />
                    <p>
                      {search.trim()
                        ? `Nothing matches "${search.trim()}".`
                        : 'Nothing to sell here.'}
                    </p>
                  </div>
                ) : (
                  <ItemGrid
                    items={items}
                    index={index}
                    flashing={flashing}
                    onTap={tap}
                    onLongPress={canMarkSoldOut ? setOnSale : undefined}
                  />
                )}
              </div>
            </>
          )}
          {!wide && (
            <CartBar
              cart={cart}
              index={index}
              actions={actions}
              bump={bump}
              onOpen={() => setCartOpen(true)}
            />
          )}
        </main>
        {wide && <CartColumn cart={cart} index={index} actions={actions} />}
      </div>

      <div aria-live="polite" className="sr-only">
        {cart.count > 0 ? `Total ${total}` : ''}
      </div>

      {onSale && (
        <Panel
          onOpenChange={(open) => !open && setOnSale(null)}
          title={onSale.name}
          description={
            index.soldOut(onSale)
              ? `Sold out at ${catalog.data?.store.name ?? 'this store'}.`
              : `Ran out? Mark it sold out at ${catalog.data?.store.name ?? 'this store'} until it's back.`
          }
          footer={
            <>
              <Button variant="outline" className="h-12" onClick={() => setOnSale(null)}>
                Cancel
              </Button>
              <Button
                className="h-12"
                variant={index.soldOut(onSale) ? 'default' : 'destructive'}
                disabled={savingSale}
                onClick={() => setAvailable(onSale, index.soldOut(onSale))}
              >
                {index.soldOut(onSale) ? 'Back on sale' : 'Mark sold out'}
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted-foreground">
            Every register at this store stops offering it until it's back on sale.
          </p>
        </Panel>
      )}
      {picking && (
        <ItemSheet
          item={picking}
          index={index}
          onClose={() => setPicking(null)}
          onAdd={(line) => {
            const undo = cart.add(line)
            confirmAdded(picking, undo)
            setPicking(null)
          }}
        />
      )}

      {cartOpen && !wide && (
        <Panel
          onOpenChange={setCartOpen}
          title="Current order"
          footer={<CartSheetFooter cart={cart} index={index} actions={actions} />}
        >
          <CartSheetBody cart={cart} index={index} actions={actions} />
        </Panel>
      )}

      {tabsOpen &&
        (data.floor ? (
          <FloorSheet
            data={data}
            floor={data.floor}
            onPickTab={(id) => pickTab({ id })}
            onNewTabAt={(table) => {
              setTarget(null)
              setSeat(table)
              setTabsOpen(false)
            }}
            onError={fail}
            onClose={() => setTabsOpen(false)}
          />
        ) : (
          <TabsSheet data={data} onPick={pickTab} onClose={() => setTabsOpen(false)} />
        ))}

      {tabActions && target && data.floor && (
        <TabActions
          data={data}
          floor={data.floor}
          order={target}
          index={index}
          onOrder={(order) => setTarget(order)}
          onAgain={(lines) => {
            for (const line of lines) cart.add(line)
            setTabActions(false)
            setBump((n) => n + 1)
            toast.success('The last round is in the cart. Check it, then Add to tab.', NOTICE)
          }}
          onDone={(message) => {
            setTabActions(false)
            void refreshTabs()
            toast.success(message, NOTICE)
          }}
          onError={fail}
          onClose={() => setTabActions(false)}
        />
      )}

      {naming && (
        <Panel
          onOpenChange={setNaming}
          title="Open a tab"
          description="Add to it later from Tabs."
          footer={
            <Button
              size="touch"
              className="w-full"
              disabled={!tabName.trim() || busy}
              onClick={() => openTab()}
            >
              Open tab
            </Button>
          }
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={tabNameId} className="text-sm font-medium">
              Name
            </label>
            <Input
              id={tabNameId}
              className="h-12 text-base"
              value={tabName}
              maxLength={100}
              placeholder="Table 4"
              autoFocus
              onChange={(e) => setTabName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && tabName.trim() && openTab()}
            />
          </div>
        </Panel>
      )}

      {charging && (
        <TenderSheet
          order={charging}
          data={data}
          paymentTypes={paymentTypes}
          extras={extraTenders}
          buyer={buyer}
          onBuyer={setBuyer}
          onError={fail}
          onOrder={setPaying}
          onQr={setQr}
          onPaid={(paid) => {
            setPaying(null)
            setQr(null)
            void finish(paid)
          }}
          onClose={(order) => {
            setPaying(null)
            setQr(null)
            setCharging(null)
            setBuyer(null)
            void refreshTabs()
            onOrderLeftOpen?.(order)
          }}
        />
      )}

      {receipt && (
        <ReceiptSheet
          order={receipt.order}
          changeMinor={receipt.changeMinor}
          showVariant={(variantId) => {
            const item = variantId ? index.itemOfVariant.get(variantId) : undefined
            return !item || index.liveVariants(item).length > 1
          }}
          actions={receiptActions?.(receipt.order)}
          onNext={() => setReceipt(null)}
        />
      )}
    </div>
  )
}
