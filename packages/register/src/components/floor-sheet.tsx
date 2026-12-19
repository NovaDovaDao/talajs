import type { FloorTab, FloorTable, FloorView } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Plus, Receipt, UserRound } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { RegisterData, RegisterFloor } from '../data'
import { money } from '../money'
import { tabAge, tabAgeClass, useNow } from '../tab-age'
import { Panel } from './panel'

/** How often the floor refreshes while it's open: other registers open and close tabs. */
export const FLOOR_POLL_MS = 15_000

export const floorKey = (data: RegisterData) => ['register', data.key, 'floor'] as const

export function useFloor(data: RegisterData, floor: RegisterFloor, poll = true) {
  return useQuery({
    queryKey: floorKey(data),
    queryFn: () => floor.load(),
    refetchInterval: poll ? FLOOR_POLL_MS : false,
  })
}

const tabLabel = (t: { tabName: string | null; number: string }) => t.tabName ?? `Order ${t.number}`
const sum = (tabs: FloorTab[]) => tabs.reduce((s, t) => s + t.balanceDueMinor, 0)

/**
 * The floor: each section's tables as tiles (on its grid when tables have spots), then bar tabs.
 * Tap a free table to start a tab there, a table with a tab to add to it.
 */
export function FloorSheet({
  data,
  floor,
  onPickTab,
  onNewTabAt,
  onError,
  onClose,
}: {
  data: RegisterData
  floor: RegisterFloor
  onPickTab: (tabId: string) => void
  onNewTabAt: (table: FloorTable) => void
  onError: (error: unknown) => void
  onClose: () => void
}) {
  const now = useNow()
  const view = useFloor(data, floor)
  const [mine, setMine] = useState(false)
  const [choosing, setChoosing] = useState<FloorTable | null>(null)
  const [handingOff, setHandingOff] = useState(false)
  const me = floor.staffProfileId

  const close = (open: boolean) => !open && onClose()
  if (handingOff && view.data) {
    const myTabs = view.data.tabs.filter((t) => t.staffProfileId === me)
    return (
      <HandOffPanel
        data={data}
        floor={floor}
        title="Hand off my tabs"
        description={`${myTabs.length === 1 ? '1 tab' : `${myTabs.length} tabs`} go to who you pick.`}
        exclude={me}
        orderIds={myTabs.map((t) => t.id)}
        onError={onError}
        onDone={() => {
          void view.refetch()
          setHandingOff(false)
        }}
        onBack={() => setHandingOff(false)}
      />
    )
  }

  if (choosing && view.data) {
    const tabs = view.data.tabs.filter((t) => t.tableId === choosing.id)
    return (
      <Panel
        onOpenChange={close}
        title={
          <span className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Back"
              onClick={() => setChoosing(null)}
            >
              <ArrowLeft />
            </Button>
            {choosing.name}
          </span>
        }
        description="Pick a check, or start another one here."
        footer={
          <Button size="touch" className="w-full" onClick={() => onNewTabAt(choosing)}>
            <Plus /> New check at {choosing.name}
          </Button>
        }
      >
        <TabList tabs={tabs} now={now} onPick={(t) => onPickTab(t.id)} />
      </Panel>
    )
  }

  const v = view.data
  const isMine = (t: FloorTab) => !mine || t.staffProfileId === me
  const barTabs = v?.tabs.filter((t) => t.tableId === null && isMine(t)) ?? []
  const myCount = v?.tabs.filter((t) => me && t.staffProfileId === me).length ?? 0

  return (
    <Panel
      onOpenChange={close}
      title="Tables and tabs"
      className="sm:max-w-3xl"
      footer={
        me && myCount > 0 ? (
          <Button
            size="touch"
            variant="outline"
            className="w-full"
            onClick={() => setHandingOff(true)}
          >
            <UserRound /> Hand off my tabs ({myCount})
          </Button>
        ) : undefined
      }
    >
      {view.isPending ? (
        <p className="py-6 text-center text-muted-foreground">Loading…</p>
      ) : view.error || !v ? (
        <p className="py-6 text-center text-destructive">Couldn't load the floor.</p>
      ) : (
        <div className="flex flex-col gap-5">
          {me && (
            <fieldset className="flex gap-1 self-start rounded-lg border p-0.5">
              <legend className="sr-only">Show</legend>
              {[
                [false, 'Everyone'],
                [true, 'Mine'],
              ].map(([value, label]) => (
                <Button
                  key={label as string}
                  size="sm"
                  className="h-10 px-4"
                  variant={mine === value ? 'default' : 'ghost'}
                  aria-pressed={mine === value}
                  onClick={() => setMine(value as boolean)}
                >
                  {label}
                </Button>
              ))}
            </fieldset>
          )}
          {v.sections.map((section) => {
            const tables = v.tables.filter((t) => t.sectionId === section.id)
            if (tables.length === 0) return null
            return (
              <section key={section.id} className="flex flex-col gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">{section.name}</h3>
                <Tables
                  tables={tables}
                  tile={(table) => {
                    const tabs = v.tabs.filter((t) => t.tableId === table.id)
                    return (
                      <Tile
                        table={table}
                        tabs={tabs}
                        now={now}
                        dimmed={
                          mine && tabs.length > 0 && !tabs.some((t) => t.staffProfileId === me)
                        }
                        onTap={() => {
                          const [only, ...more] = tabs
                          if (!only) onNewTabAt(table)
                          else if (more.length === 0) onPickTab(only.id)
                          else setChoosing(table)
                        }}
                      />
                    )
                  }}
                />
              </section>
            )
          })}
          <section className="flex flex-col gap-1">
            <h3 className="text-sm font-medium text-muted-foreground">Bar tabs</h3>
            {barTabs.length === 0 ? (
              <p className="py-3 text-sm text-muted-foreground">
                No bar tabs. Add items, then Open tab.
              </p>
            ) : (
              <TabList tabs={barTabs} now={now} onPick={(t) => onPickTab(t.id)} />
            )}
          </section>
        </div>
      )}
    </Panel>
  )
}

/** Tables on the section's grid when any has a spot (the rest after it), else tiles in order. */
function Tables({
  tables,
  tile,
}: {
  tables: FloorView['tables']
  tile: (table: FloorTable) => ReactNode
}) {
  const placed = tables.filter((t) => t.grid)
  const loose = tables.filter((t) => !t.grid)
  const cols = Math.max(0, ...placed.map((t) => (t.grid ? t.grid.col + t.grid.w - 1 : 0)))
  return (
    <>
      {placed.length > 0 && (
        <div
          data-floor-grid
          className="grid auto-rows-[5.5rem] gap-2 overflow-x-auto"
          style={{ gridTemplateColumns: `repeat(${cols}, 7rem)` }}
        >
          {placed.map((t) =>
            t.grid ? (
              <div
                key={t.id}
                className="flex"
                style={{
                  gridRow: `${t.grid.row} / span ${t.grid.h}`,
                  gridColumn: `${t.grid.col} / span ${t.grid.w}`,
                }}
              >
                {tile(t)}
              </div>
            ) : null,
          )}
        </div>
      )}
      {loose.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
          {loose.map((t) => (
            <div key={t.id} className="flex h-[5.5rem]">
              {tile(t)}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

const KIND: Record<FloorTable['kind'], string> = { TABLE: 'Table', BOOTH: 'Booth', SEAT: 'Seat' }

function Tile({
  table,
  tabs,
  now,
  dimmed,
  onTap,
}: {
  table: FloorTable
  tabs: FloorTab[]
  now: Date
  dimmed: boolean
  onTap: () => void
}) {
  const oldest = tabs[0]
  const age = oldest ? tabAge(oldest.openedAt, now) : null
  const currency = oldest?.currency ?? ''
  const label = oldest
    ? `${table.name}: ${tabs.length === 1 ? tabLabel(oldest) : `${tabs.length} checks`}, ${money(sum(tabs), currency)} due`
    : `${table.name}: free ${KIND[table.kind].toLowerCase()} for ${table.seats}`
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={label}
      data-table={table.name}
      className={`flex w-full flex-col justify-between rounded-lg border p-2 text-left transition-opacity focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none ${
        oldest ? 'border-primary/50 bg-primary/10' : 'border-dashed bg-card text-muted-foreground'
      } ${dimmed ? 'opacity-40' : ''} ${table.kind === 'SEAT' ? 'rounded-full px-3' : ''}`}
    >
      <span className="flex items-baseline justify-between gap-1">
        <span className="truncate font-semibold text-foreground">{table.name}</span>
        {tabs.length > 1 && (
          <span className="shrink-0 rounded bg-primary px-1 text-xs text-primary-foreground">
            {tabs.length}
          </span>
        )}
      </span>
      {oldest && age ? (
        <span className="flex flex-col text-xs leading-tight">
          {tabs.length === 1 && oldest.tabName && oldest.tabName !== table.name && (
            <span className="truncate text-foreground">{oldest.tabName}</span>
          )}
          <span className="font-medium tabular-nums text-foreground">
            {money(sum(tabs), currency)}
          </span>
          <span className="truncate">
            <span className={tabAgeClass[age.level]}>{age.label}</span>
            {oldest.staffName && (
              <span className="text-muted-foreground"> · {oldest.staffName}</span>
            )}
          </span>
        </span>
      ) : (
        <span className="text-xs">{table.seats === 1 ? '1 seat' : `${table.seats} seats`}</span>
      )}
    </button>
  )
}

const since = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(iso))

function TabList({
  tabs,
  now,
  onPick,
}: {
  tabs: FloorTab[]
  now: Date
  onPick: (tab: FloorTab) => void
}) {
  if (tabs.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground">
        <Receipt className="size-8" />
        <p>No open checks here.</p>
      </div>
    )
  }
  return (
    <ul className="flex flex-col divide-y">
      {tabs.map((t) => {
        const age = tabAge(t.openedAt, now)
        const round = t.lastLineAt ? tabAge(t.lastLineAt, now).label : null
        return (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onPick(t)}
              className="flex min-h-14 w-full items-center gap-3 px-1 text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{tabLabel(t)}</span>
                <span className="block text-sm text-muted-foreground">
                  Since {since(t.openedAt)} ·{' '}
                  <span className={tabAgeClass[age.level]}>{age.label}</span>
                  {round && ` · last round ${round} ago`}
                  {t.staffName && ` · ${t.staffName}`}
                </span>
              </span>
              <span className="font-medium tabular-nums">
                {money(t.balanceDueMinor, t.currency)}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

type FloorStaff = FloorView['staff'][number]

/** Pick a server to give tabs to. */
export function HandOffPanel({
  data,
  floor,
  title,
  description,
  exclude,
  orderIds,
  onDone,
  onBack,
  onError,
}: {
  data: RegisterData
  floor: RegisterFloor
  title: string
  description: string
  /** Not offered: whoever has them now. */
  exclude: string | null
  orderIds: string[]
  onDone: (to: FloorStaff) => void
  onBack: () => void
  onError?: (error: unknown) => void
}) {
  const staff = useFloor(data, floor, false)
  const [busy, setBusy] = useState(false)
  const give = async (to: FloorStaff) => {
    setBusy(true)
    try {
      await floor.handOff(orderIds, to.id)
      onDone(to)
    } catch (error) {
      onError?.(error)
    } finally {
      setBusy(false)
    }
  }
  const people = staff.data?.staff.filter((s) => s.id !== exclude) ?? []
  return (
    <Panel
      onOpenChange={(open) => !open && onBack()}
      title={
        <span className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="Back" onClick={onBack}>
            <ArrowLeft />
          </Button>
          {title}
        </span>
      }
      description={description}
    >
      {staff.isPending ? (
        <p className="py-6 text-center text-muted-foreground">Loading…</p>
      ) : people.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground">
          No one else to hand off to. Add staff in the admin first.
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {people.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => give(p)}
                className="flex min-h-14 w-full items-center gap-3 px-1 text-left font-medium disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <UserRound className="size-5 text-muted-foreground" />
                <span className="flex-1">{p.name}</span>
                {p.working && <span className="text-sm text-muted-foreground">Working</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
