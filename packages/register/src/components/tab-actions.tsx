import type { Order } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Checkbox } from '@talajs/ui/components/checkbox'
import { Input } from '@talajs/ui/components/input'
import {
  ArrowLeft,
  ArrowRightLeft,
  Combine,
  MapPin,
  Repeat,
  SquareSplitHorizontal,
  UserRound,
} from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import type { CartLine, CatalogIndex } from '../cart'
import type { MoveTo, RegisterData, RegisterFloor } from '../data'
import { money } from '../money'
import { HandOffPanel, useFloor } from './floor-sheet'
import { Panel } from './panel'

type View = 'menu' | 'table' | 'items' | 'merge' | 'handoff'

const tabLabel = (t: { tabName: string | null; number: string }) => t.tabName ?? `Order ${t.number}`

/**
 * The lines of the last round: everything added in the tab's latest addition, as cart lines. Lines
 * whose item is no longer sold are left out.
 */
export function lastRound(order: Order, index: CatalogIndex): Omit<CartLine, 'key'>[] {
  const live = order.lines.filter((l) => !l.voidedAt && l.variantId)
  const latest = live
    .map((l) => l.addedAt)
    .sort()
    .at(-1)
  return live.flatMap((l) => {
    const item = l.variantId ? index.itemOfVariant.get(l.variantId) : undefined
    if (l.addedAt !== latest || !item || !l.variantId || !index.sellable(item)) return []
    return [
      {
        itemId: item.id,
        variantId: l.variantId,
        modifierIds: l.modifiers.flatMap((m) => (m.modifierId ? [m.modifierId] : [])),
        quantity: l.quantity,
        note: l.note ?? '',
      },
    ]
  })
}

/** What can be done with a tab beyond adding to it and charging it. */
export function TabActions({
  data,
  floor,
  order,
  index,
  onOrder,
  onAgain,
  onDone,
  onError,
  onClose,
}: {
  data: RegisterData
  floor: RegisterFloor
  order: Order
  index: CatalogIndex
  /** The tab changed (or, after a merge, is now this one). */
  onOrder: (order: Order | null) => void
  /** Another round: put these lines in the cart. */
  onAgain: (lines: Omit<CartLine, 'key'>[]) => void
  onDone: (message: string) => void
  onError: (error: unknown) => void
  onClose: () => void
}) {
  const [view, setView] = useState<View>('menu')
  const [busy, setBusy] = useState(false)
  const floorView = useFloor(data, floor, false)
  const others = floorView.data?.tabs.filter((t) => t.id !== order.id) ?? []
  const round = lastRound(order, index)
  const live = order.lines.filter((l) => !l.voidedAt)
  const label = tabLabel(order)

  const run = async (work: () => Promise<string>) => {
    setBusy(true)
    try {
      const message = await work()
      void floorView.refetch()
      onDone(message)
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  const back = (
    <Button size="icon-sm" variant="ghost" aria-label="Back" onClick={() => setView('menu')}>
      <ArrowLeft />
    </Button>
  )
  const titled = (text: string) => (
    <span className="flex items-center gap-1">
      {back}
      {text}
    </span>
  )
  const close = (open: boolean) => !open && !busy && onClose()

  if (view === 'handoff') {
    return (
      <HandOffPanel
        data={data}
        floor={floor}
        title="Hand off"
        description={`Who serves ${label} now?`}
        exclude={order.staffProfileId}
        orderIds={[order.id]}
        onError={onError}
        onBack={() => setView('menu')}
        onDone={async (to) => {
          onOrder(await data.loadOrder(order.id))
          void floorView.refetch()
          onDone(`${label} is ${to.name}'s now`)
        }}
      />
    )
  }

  if (view === 'table') {
    const v = floorView.data
    return (
      <Panel
        onOpenChange={close}
        title={titled('Move to table')}
        description={`Where is ${label} now?`}
      >
        {!v ? (
          <p className="py-6 text-center text-muted-foreground">Loading…</p>
        ) : (
          <div className="flex flex-col gap-4">
            {v.sections.map((s) => {
              const tables = v.tables.filter((t) => t.sectionId === s.id)
              if (tables.length === 0) return null
              return (
                <section key={s.id} className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium text-muted-foreground">{s.name}</h3>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
                    {tables.map((t) => {
                      const taken = v.tabs.some((x) => x.tableId === t.id && x.id !== order.id)
                      return (
                        <Button
                          key={t.id}
                          variant={order.tableId === t.id ? 'default' : 'outline'}
                          className="h-14 flex-col gap-0"
                          disabled={busy || order.tableId === t.id}
                          onClick={() =>
                            run(async () => {
                              onOrder(await floor.moveTab(order, t.id))
                              return `${label} moved to ${t.name}`
                            })
                          }
                        >
                          {t.name}
                          {taken && (
                            <span className="text-xs font-normal opacity-70">has a tab</span>
                          )}
                        </Button>
                      )
                    })}
                  </div>
                </section>
              )
            })}
            <Button
              variant="outline"
              className="h-12"
              disabled={busy || order.tableId === null}
              onClick={() =>
                run(async () => {
                  onOrder(await floor.moveTab(order, null))
                  return `${label} is a bar tab now`
                })
              }
            >
              No table (a bar tab)
            </Button>
          </div>
        )}
      </Panel>
    )
  }

  if (view === 'items') {
    return (
      <MoveItems
        order={order}
        others={others}
        busy={busy}
        title={titled('Move items')}
        onClose={close}
        onMove={(lineIds, to, toLabel) =>
          run(async () => {
            const moved = await floor.moveLines(order, lineIds, to)
            onOrder(moved.from)
            const n = lineIds.length === 1 ? '1 item' : `${lineIds.length} items`
            return `Moved ${n} to ${toLabel ?? tabLabel(moved.to)}`
          })
        }
      />
    )
  }

  if (view === 'merge') {
    return (
      <Panel
        onOpenChange={close}
        title={titled('Merge into another tab')}
        description={`Everything on ${label} goes to the tab you pick, and ${label} closes.`}
      >
        {others.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">No other open tabs.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {others.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      onOrder(await floor.merge(order, t.id))
                      return `${label} merged into ${tabLabel(t)}`
                    })
                  }
                  className="flex min-h-14 w-full items-center gap-3 px-1 text-left disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{tabLabel(t)}</span>
                  <span className="tabular-nums">{money(t.balanceDueMinor, t.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    )
  }

  const action = (
    icon: ReactNode,
    text: string,
    hint: string,
    onClick: () => void,
    off = false,
  ) => (
    <li>
      <button
        type="button"
        disabled={off || busy}
        onClick={onClick}
        className="flex min-h-14 w-full items-center gap-3 px-1 text-left disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <span className="text-muted-foreground [&_svg]:size-5">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{text}</span>
          <span className="block text-sm text-muted-foreground">{hint}</span>
        </span>
      </button>
    </li>
  )

  return (
    <Panel
      onOpenChange={close}
      title={label}
      description={[order.tableName, `${money(order.balanceDueMinor, order.currency)} due`]
        .filter(Boolean)
        .join(' · ')}
    >
      <ul className="flex flex-col divide-y">
        {action(
          <Repeat />,
          'Another round',
          round.length > 0
            ? `Puts the last round in the cart: ${round.length === 1 ? '1 item' : `${round.length} items`}.`
            : 'Nothing to repeat yet.',
          () => onAgain(round),
          round.length === 0,
        )}
        {action(<MapPin />, 'Move to table', order.tableName ?? 'At the bar', () =>
          setView('table'),
        )}
        {action(
          <SquareSplitHorizontal />,
          'Move items',
          'To another tab, or a new check for one guest.',
          () => setView('items'),
          live.length === 0,
        )}
        {action(
          <Combine />,
          'Merge into another tab',
          'Join two tabs into one.',
          () => setView('merge'),
          others.length === 0,
        )}
        {action(<UserRound />, 'Hand off', 'Give this tab to another server.', () =>
          setView('handoff'),
        )}
      </ul>
      <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
        <ArrowRightLeft className="size-4" /> To split the bill evenly, charge the tab and use
        Split.
      </p>
    </Panel>
  )
}

function MoveItems({
  order,
  others,
  busy,
  title,
  onClose,
  onMove,
}: {
  order: Order
  others: { id: string; tabName: string | null; number: string }[]
  busy: boolean
  title: ReactNode
  onClose: (open: boolean) => void
  onMove: (lineIds: string[], to: MoveTo, label?: string) => void
}) {
  const live = order.lines.filter((l) => !l.voidedAt)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [dest, setDest] = useState<string>('new')
  const [name, setName] = useState('')
  const nameId = useId()
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const newName = name.trim()
  const ready = picked.size > 0 && (dest !== 'new' || newName.length > 0)
  const move = () => {
    if (!ready) return
    const ids = live.filter((l) => picked.has(l.id)).map((l) => l.id)
    if (dest === 'new')
      onMove(ids, { newTab: { tabName: newName, tableId: order.tableId } }, newName)
    else onMove(ids, { orderId: dest })
  }
  return (
    <Panel
      onOpenChange={onClose}
      title={title}
      footer={
        <Button size="touch" className="w-full" disabled={!ready || busy} onClick={move}>
          {picked.size === 0
            ? 'Pick items to move'
            : `Move ${picked.size === 1 ? '1 item' : `${picked.size} items`}`}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col divide-y">
          {live.map((l) => (
            <li key={l.id}>
              <label htmlFor={`move-${l.id}`} className="flex min-h-12 items-center gap-3 px-1">
                <Checkbox
                  id={`move-${l.id}`}
                  className="size-5"
                  checked={picked.has(l.id)}
                  onCheckedChange={() => toggle(l.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    {l.quantity > 1 && `${l.quantity} × `}
                    {l.itemName}
                    {l.variantName && ` · ${l.variantName}`}
                  </span>
                  {l.modifiers.length > 0 && (
                    <span className="block truncate text-sm text-muted-foreground">
                      {l.modifiers.map((m) => m.name).join(', ')}
                    </span>
                  )}
                </span>
                <span className="tabular-nums">{money(l.lineTotalMinor, order.currency)}</span>
              </label>
            </li>
          ))}
        </ul>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Move to</legend>
          <label className="flex min-h-11 items-center gap-3 px-1">
            <input
              type="radio"
              name="move-to"
              className="size-5 accent-primary"
              checked={dest === 'new'}
              onChange={() => setDest('new')}
            />
            A new check{order.tableName ? ` at ${order.tableName}` : ''}
          </label>
          {dest === 'new' && (
            <div className="flex flex-col gap-1.5 pl-9">
              <label htmlFor={nameId} className="sr-only">
                Name of the new check
              </label>
              <Input
                id={nameId}
                className="h-12 text-base"
                value={name}
                maxLength={100}
                placeholder="Guest's name"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          )}
          {others.map((t) => (
            <label key={t.id} className="flex min-h-11 items-center gap-3 px-1">
              <input
                type="radio"
                name="move-to"
                className="size-5 accent-primary"
                checked={dest === t.id}
                onChange={() => setDest(t.id)}
              />
              {tabLabel(t)}
            </label>
          ))}
        </fieldset>
      </div>
    </Panel>
  )
}
