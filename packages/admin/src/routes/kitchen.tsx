import type { Category, KitchenLine, KitchenTicket, KitchenTickets } from '@talajs/contracts'
import { useNow } from '@talajs/register'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@talajs/ui/components/dropdown-menu'
import { cn } from '@talajs/ui/utils'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChefHat, Filter, Maximize, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { waiting } from '@/lib/kitchen'
import { errorMessage, useAction, useAll, useTenantKey } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

const REFRESH_MS = 5_000

/** Which categories this screen shows (none chosen = everything), kept in this browser. */
function useCategoryFilter(storeId: string) {
  const key = `tala-admin:kitchen-categories:${storeId}`
  const [ids, setIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '[]') as string[]
    } catch {
      return []
    }
  })
  const set = (next: string[]) => {
    setIds(next)
    localStorage.setItem(key, JSON.stringify(next))
  }
  return [ids, set] as const
}

const shows = (filter: string[]) => (line: KitchenLine) =>
  filter.length === 0 || line.categoryIds.some((id) => filter.includes(id))

function LineRow({ line, onToggle }: { line: KitchenLine; onToggle: () => void }) {
  const made = line.preparedAt !== null
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        className={cn(
          'flex w-full items-start gap-3 rounded-md px-2 py-2 text-left hover:bg-muted',
          made && 'text-muted-foreground line-through',
        )}
      >
        <span className="min-w-6 text-lg font-semibold tabular-nums">{line.quantity}×</span>
        <span className="flex-1">
          <span className="text-base font-medium">
            {line.itemName}
            {line.variantName ? ` (${line.variantName})` : ''}
          </span>
          {line.modifiers.length > 0 && (
            <span className="block text-sm">{line.modifiers.join(', ')}</span>
          )}
          {line.note && (
            <span className="block text-sm font-medium text-amber-700 dark:text-amber-400">
              {line.note}
            </span>
          )}
        </span>
        {made && <Check className="mt-1 size-4 shrink-0" />}
      </button>
    </li>
  )
}

function TicketCard({
  ticket,
  lines,
  now,
  onToggle,
  onAll,
}: {
  ticket: KitchenTicket
  lines: KitchenLine[]
  now: number
  onToggle: (line: KitchenLine) => void
  onAll: () => void
}) {
  const open = lines.filter((l) => l.preparedAt === null)
  const oldest = open.reduce<string | null>(
    (min, l) => (min === null || l.addedAt < min ? l.addedAt : min),
    null,
  )
  const wait = waiting(oldest ?? ticket.openedAt, now)
  return (
    <article
      className={cn(
        'flex flex-col rounded-lg border-2 bg-card',
        wait.level === 'late'
          ? 'border-destructive'
          : wait.level === 'slow'
            ? 'border-amber-500'
            : 'border-border',
      )}
    >
      <header className="flex items-baseline justify-between gap-2 border-b px-3 py-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">
            {ticket.tabName ?? `#${ticket.number}`}
          </h2>
          {(ticket.tabName || ticket.tableName) && (
            <p className="text-xs text-muted-foreground">
              #{ticket.number}
              {ticket.tableName && ticket.tableName !== ticket.tabName && ` · ${ticket.tableName}`}
            </p>
          )}
          {ticket.pickupAt !== undefined && (
            <p className="text-xs font-medium text-primary">
              Online ·{' '}
              {ticket.pickupAt
                ? `pickup ${new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(ticket.pickupAt))}`
                : 'as soon as possible'}
            </p>
          )}
        </div>
        <span
          className={cn(
            'shrink-0 text-sm font-medium tabular-nums',
            wait.level === 'late' && 'text-destructive',
            wait.level === 'slow' && 'text-amber-600 dark:text-amber-400',
          )}
        >
          {wait.label}
        </span>
      </header>
      <ul className="flex-1 p-1">
        {lines.map((l) => (
          <LineRow key={l.id} line={l} onToggle={() => onToggle(l)} />
        ))}
      </ul>
      <footer className="border-t p-2">
        <Button className="w-full" size="lg" onClick={onAll} disabled={open.length === 0}>
          <Check /> Done
        </Button>
      </footer>
    </article>
  )
}

/** The kitchen and bar screen: tickets to make, the longest waiting first. */
export function Kitchen() {
  const tenant = useTenant()
  const storeId = tenant.storeId
  if (!storeId) {
    return (
      <>
        <PageHeader title="Kitchen" />
        <PageBody>
          <EmptyState icon={<ChefHat />} title="No store yet" description="Create a store first." />
        </PageBody>
      </>
    )
  }
  const store = tenant.stores.find((s) => s.id === storeId)
  if (!store?.kitchenSince) return <KitchenOff storeId={storeId} />
  return <KitchenScreen key={storeId} storeId={storeId} />
}

/** The screen is off at this store: say so, and let a manager turn it on. */
function KitchenOff({ storeId }: { storeId: string }) {
  const tenant = useTenant()
  const turnOn = useAction(
    (_: void, { api, tenant }) =>
      api.patch(tenant.path(`/stores/${storeId}`), { kitchenScreen: true }),
    { success: 'Kitchen screen on' },
  )
  return (
    <>
      <PageHeader title="Kitchen" />
      <PageBody>
        <EmptyState
          icon={<ChefHat />}
          title="The kitchen screen is off at this store"
          description={
            tenant.can('MANAGER')
              ? 'Turn it on when someone in the kitchen or bar will use it. It starts with what is sold from then on.'
              : 'Ask a manager to turn it on in Stores.'
          }
          action={
            tenant.can('MANAGER') && (
              <Button onClick={() => turnOn.mutate()} disabled={turnOn.isPending}>
                Turn on the kitchen screen
              </Button>
            )
          }
        />
      </PageBody>
    </>
  )
}

function KitchenScreen({ storeId }: { storeId: string }) {
  const { api } = useApp()
  const tenant = useTenant()
  const queryKey = useTenantKey()('/kitchen', storeId)
  const client = useQueryClient()
  const now = useNow(15_000).getTime()
  const [filter, setFilter] = useCategoryFilter(storeId)
  const categories = useAll<Category>('/categories')
  const screen = useQuery({
    queryKey,
    queryFn: () => api.get<KitchenTickets>(tenant.path('/kitchen'), { storeId }),
    refetchInterval: REFRESH_MS,
  })

  const mark = useMutation({
    mutationFn: (v: { orderId: string; lineIds?: string[]; prepared: boolean }) =>
      api.post<KitchenTicket>(tenant.path('/kitchen/prepared'), v),
    onMutate: async (v) => {
      // Show it straight away; the next refresh has the server's view.
      await client.cancelQueries({ queryKey })
      const at = new Date().toISOString()
      client.setQueryData<KitchenTickets>(queryKey, (old) =>
        old
          ? {
              ...old,
              tickets: old.tickets.map((t) =>
                t.orderId !== v.orderId
                  ? t
                  : {
                      ...t,
                      lines: t.lines.map((l) =>
                        !v.lineIds || v.lineIds.includes(l.id)
                          ? { ...l, preparedAt: v.prepared ? at : null }
                          : l,
                      ),
                    },
              ),
            }
          : old,
      )
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => client.invalidateQueries({ queryKey }),
  })

  const visible = shows(filter)
  const tickets = (screen.data?.tickets ?? [])
    .map((t) => ({ ticket: t, lines: t.lines.filter(visible) }))
    .filter((t) => t.lines.some((l) => l.preparedAt === null))
  const done = (screen.data?.done ?? []).filter((t) => t.lines.some(visible))

  return (
    <>
      <PageHeader
        title="Kitchen"
        description="Tap a line when it's made, or Done for the whole ticket. Updates every few seconds."
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <Filter /> {filter.length === 0 ? 'Everything' : `${filter.length} categories`}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>Show on this screen</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={filter.length === 0}
                  onCheckedChange={() => setFilter([])}
                >
                  Everything
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                {(categories.data ?? []).map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.id}
                    checked={filter.includes(c.id)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(on) =>
                      setFilter(on ? [...filter, c.id] : filter.filter((id) => id !== c.id))
                    }
                  >
                    {c.name}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              size="icon"
              aria-label="Full screen"
              onClick={() => document.documentElement.requestFullscreen?.()}
            >
              <Maximize />
            </Button>
          </>
        }
      />
      <PageBody>
        {screen.isPending ? (
          <Loading />
        ) : screen.error ? (
          <ErrorState error={screen.error} retry={() => screen.refetch()} />
        ) : (
          <>
            {tickets.length === 0 ? (
              <EmptyState
                icon={<ChefHat />}
                title="All caught up"
                description="New orders show up here by themselves."
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] items-start gap-3">
                {tickets.map(({ ticket, lines }) => (
                  <TicketCard
                    key={ticket.orderId}
                    ticket={ticket}
                    lines={lines}
                    now={now}
                    onToggle={(l) =>
                      mark.mutate({
                        orderId: ticket.orderId,
                        lineIds: [l.id],
                        prepared: l.preparedAt === null,
                      })
                    }
                    onAll={() =>
                      mark.mutate({
                        orderId: ticket.orderId,
                        lineIds: lines.filter((l) => l.preparedAt === null).map((l) => l.id),
                        prepared: true,
                      })
                    }
                  />
                ))}
              </div>
            )}
            {done.length > 0 && (
              <section className="flex flex-wrap items-center gap-2 border-t pt-3">
                <span className="text-sm text-muted-foreground">Just done:</span>
                {done.map((t) => (
                  <Badge key={t.orderId} variant="secondary" className="gap-1 py-1 pr-1">
                    {t.tabName ?? `#${t.number}`}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2"
                      aria-label={`Bring back ${t.tabName ?? `#${t.number}`}`}
                      onClick={() =>
                        mark.mutate({
                          orderId: t.orderId,
                          lineIds: t.lines.filter(visible).map((l) => l.id),
                          prepared: false,
                        })
                      }
                    >
                      <Undo2 /> Bring back
                    </Button>
                  </Badge>
                ))}
              </section>
            )}
          </>
        )}
      </PageBody>
    </>
  )
}
