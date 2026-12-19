import type {
  Channel,
  FiscalAccount,
  OrderListItem,
  OrderTotals,
  PaymentModule,
  PaymentType,
  StaffProfile,
  Store,
} from '@talajs/contracts'
import { tabAge, tabAgeClass, useNow } from '@talajs/register'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@talajs/ui/components/dropdown-menu'
import { Field, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@talajs/ui/components/sheet'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { Tabs, TabsList, TabsTrigger } from '@talajs/ui/components/tabs'
import { ArrowDown, ArrowUp, Columns3, Download, ListFilter, ReceiptText, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { FulfillmentBadge, OrderStatusBadge } from '@/components/order-status'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading, LoadMore } from '@/components/states'
import { money, when } from '@/lib/format'
import { usePaymentModules } from '@/lib/payments'
import { useAll, useList, useResource } from '@/lib/queries'
import { useFiscalAccount } from '@/lib/register-data'
import { useApp, useTenant } from '@/lib/session'
import { FISCAL_STATUS } from './tax-documents'

// ── the filter, in the URL ──────────────────────────────────────────────────

type View = 'tabs' | 'open' | 'completed' | 'voided' | 'all'
const VIEWS: Record<View, { label: string; query: Record<string, string> }> = {
  tabs: { label: 'Open tabs', query: { status: 'OPEN', isTab: 'true' } },
  open: { label: 'All open', query: { status: 'OPEN' } },
  completed: { label: 'Completed', query: { status: 'COMPLETED' } },
  voided: { label: 'Voided', query: { status: 'VOIDED' } },
  all: { label: 'All', query: {} },
}

/** Query parameters the page keeps in the URL and passes to the API as they are. */
const PASSED = [
  'q',
  'refund',
  'staffProfileId',
  'customerId',
  'channelId',
  'fiscalStatus',
  'fiscalKind',
  'minTotal',
  'maxTotal',
] as const

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'last-month' | 'custom'
const PRESETS: Record<Exclude<Preset, 'custom'>, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This week',
  month: 'This month',
  'last-month': 'Last month',
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Today's business day in the store's time zone, after its day cut-off. */
function businessToday(store: Store | undefined) {
  const tz = store?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const shifted = new Date(Date.now() - (store?.dayCutoffMinutes ?? 0) * 60_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(shifted)
}

function presetRange(preset: Preset, today: string): { from?: string; to?: string } {
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
  const first = `${today.slice(0, 8)}01`
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) }
    case 'week':
      return { from: monday, to: today }
    case 'month':
      return { from: first, to: today }
    case 'last-month': {
      const end = addDays(first, -1)
      return { from: `${end.slice(0, 8)}01`, to: end }
    }
    default:
      return {}
  }
}

type Column =
  | 'opened'
  | 'closed'
  | 'tab'
  | 'staff'
  | 'customer'
  | 'payment'
  | 'channel'
  | 'fiscal'
  | 'refunded'
  | 'total'
  | 'due'
const COLUMNS: Record<Column, string> = {
  opened: 'Opened',
  closed: 'Closed',
  tab: 'Tab',
  staff: 'Staff',
  customer: 'Customer',
  payment: 'Payment',
  channel: 'Sold on',
  fiscal: 'Tax document',
  refunded: 'Refunded',
  total: 'Total',
  due: 'Due',
}
const WIDE_DEFAULT: Column[] = ['opened', 'tab', 'staff', 'payment', 'fiscal', 'total', 'due']
const NARROW_DEFAULT: Column[] = ['opened', 'total', 'due']

/** Which columns show, remembered on this device. */
function useColumns() {
  const key = 'tala-admin:order-columns'
  const [columns, setColumns] = useState<Column[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (Array.isArray(saved)) return saved.filter((c) => c in COLUMNS)
    } catch {
      // ignore
    }
    return window.matchMedia('(min-width: 1280px)').matches ? WIDE_DEFAULT : NARROW_DEFAULT
  })
  const toggle = (c: Column, on: boolean) => {
    const next = on ? [...columns, c] : columns.filter((x) => x !== c)
    setColumns(next)
    localStorage.setItem(key, JSON.stringify(next))
  }
  return { columns, toggle, has: (c: Column) => columns.includes(c) }
}

// ── filters sheet ───────────────────────────────────────────────────────────

function Select({
  id,
  value,
  onChange,
  children,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  children: ReactNode
}) {
  return (
    <select
      id={id}
      className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {children}
    </select>
  )
}

function FiltersSheet({
  params,
  set,
  fiscal,
  count,
}: {
  params: URLSearchParams
  set: (changes: Record<string, string | null>) => void
  fiscal: FiscalAccount | null
  count: number
}) {
  const types = useAll<PaymentType>('/payment-types', { includeArchived: true })
  const modules = usePaymentModules()
  const staff = useAll<StaffProfile>('/staff')
  const channels = useAll<Channel>('/channels', { includeArchived: true })
  const v = (k: string) => params.get(k) ?? ''
  const payment = params.get('paymentTypeId')
    ? `type:${params.get('paymentTypeId')}`
    : params.get('provider')
      ? `provider:${params.get('provider')}`
      : v('method')
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" className="h-10">
          <ListFilter /> Filters
          {count > 0 && <Badge variant="secondary">{count}</Badge>}
        </Button>
      </SheetTrigger>
      <SheetContent className="flex flex-col gap-0 overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Filters</SheetTitle>
          <SheetDescription>They apply as you change them.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          <Field>
            <FieldLabel htmlFor="f-payment">Paid with</FieldLabel>
            <Select
              id="f-payment"
              value={payment}
              onChange={(p) =>
                set({
                  method: p && !p.includes(':') ? p : null,
                  paymentTypeId: p.startsWith('type:') ? p.slice(5) : null,
                  provider: p.startsWith('provider:') ? p.slice(9) : null,
                })
              }
            >
              <option value="">Any way</option>
              <option value="CASH">Cash</option>
              <option value="CARD">Any card</option>
              {types.data?.map((t) => (
                <option key={t.id} value={`type:${t.id}`}>
                  {t.name}
                </option>
              ))}
              {(modules.data ?? []).map((m: PaymentModule) => (
                <option key={m.provider} value={`provider:${m.provider}`}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          {(channels.data?.length ?? 0) > 0 && (
            <Field>
              <FieldLabel htmlFor="f-channel">Sold on</FieldLabel>
              <Select
                id="f-channel"
                value={v('channelId')}
                onChange={(c) => set({ channelId: c || null })}
              >
                <option value="">Anywhere</option>
                <option value="none">In store</option>
                {channels.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="f-refund">Refunds</FieldLabel>
            <Select id="f-refund" value={v('refund')} onChange={(r) => set({ refund: r || null })}>
              <option value="">Any</option>
              <option value="any">Refunded (in full or in part)</option>
              <option value="full">Refunded in full</option>
              <option value="partial">Partly refunded</option>
              <option value="none">Not refunded</option>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="f-staff">Sold by</FieldLabel>
            <Select
              id="f-staff"
              value={v('staffProfileId')}
              onChange={(s) => set({ staffProfileId: s || null })}
            >
              <option value="">Anyone</option>
              {staff.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName}
                </option>
              ))}
            </Select>
          </Field>
          {fiscal && fiscal.status !== 'NOT_SET_UP' && (
            <>
              <Field>
                <FieldLabel htmlFor="f-fiscal">Tax document</FieldLabel>
                <Select
                  id="f-fiscal"
                  value={v('fiscalStatus')}
                  onChange={(s) => set({ fiscalStatus: s || null })}
                >
                  <option value="">Any status</option>
                  {Object.entries(FISCAL_STATUS).map(([k, s]) => (
                    <option key={k} value={k}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="f-kind">Document type</FieldLabel>
                <Select
                  id="f-kind"
                  value={v('fiscalKind')}
                  onChange={(k) => set({ fiscalKind: k || null })}
                >
                  <option value="">Any type</option>
                  {fiscal.kinds.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field>
              <FieldLabel htmlFor="f-min">Total from</FieldLabel>
              <Input
                id="f-min"
                inputMode="decimal"
                className="h-11"
                defaultValue={params.get('minTotal') ? String(Number(v('minTotal')) / 100) : ''}
                onBlur={(e) =>
                  set({
                    minTotal: e.target.value
                      ? String(Math.round(Number(e.target.value) * 100))
                      : null,
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="f-max">to</FieldLabel>
              <Input
                id="f-max"
                inputMode="decimal"
                className="h-11"
                defaultValue={params.get('maxTotal') ? String(Number(v('maxTotal')) / 100) : ''}
                onBlur={(e) =>
                  set({
                    maxTotal: e.target.value
                      ? String(Math.round(Number(e.target.value) * 100))
                      : null,
                  })
                }
              />
            </Field>
          </div>
        </div>
        <SheetFooter>
          <Button
            variant="ghost"
            onClick={() =>
              set(
                Object.fromEntries(
                  [...PASSED, 'method', 'paymentTypeId', 'provider']
                    .filter((k) => k !== 'q')
                    .map((k) => [k, null]),
                ),
              )
            }
          >
            Clear filters
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

// ── the page ────────────────────────────────────────────────────────────────

function SortHead({
  label,
  sort,
  params,
  set,
  className = '',
}: {
  label: string
  sort: 'opened' | 'closed' | 'number' | 'total'
  params: URLSearchParams
  set: (changes: Record<string, string | null>) => void
  className?: string
}) {
  const current = (params.get('sort') ?? 'opened') === sort
  const dir = params.get('dir') ?? 'desc'
  return (
    <TableHead className={className}>
      <button
        type="button"
        className="inline-flex items-center gap-1 font-medium"
        onClick={() =>
          set({
            sort: sort === 'opened' ? null : sort,
            dir: current && dir === 'desc' ? 'asc' : null,
          })
        }
      >
        {label}
        {current &&
          (dir === 'desc' ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
      </button>
    </TableHead>
  )
}

export function Orders() {
  const tenant = useTenant()
  const { api } = useApp()
  const navigate = useNavigate()
  const fiscal = useFiscalAccount()
  const [params, setParams] = useSearchParams()
  const { columns, toggle, has } = useColumns()
  const store = tenant.stores.find((s) => s.id === tenant.storeId)
  const today = businessToday(store)

  const set = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '') next.delete(k)
          else next.set(k, v)
        }
        return next
      },
      { replace: true },
    )

  const view = (params.get('view') as View | null) ?? 'all'
  const now = useNow()
  const preset = (params.get('range') as Preset | null) ?? null
  const range =
    preset && preset !== 'custom'
      ? presetRange(preset, today)
      : { from: params.get('from') ?? undefined, to: params.get('to') ?? undefined }

  const query = useMemo(() => {
    const q: Record<string, string> = { ...VIEWS[view].query }
    if (tenant.storeId) q.storeId = tenant.storeId
    for (const k of [...PASSED, 'method', 'paymentTypeId', 'provider', 'sort', 'dir']) {
      const v = params.get(k)
      if (v) q[k] = v
    }
    if (range.from) q.from = range.from
    if (range.to) q.to = range.to
    return q
  }, [params, view, tenant.storeId, range.from, range.to])

  const orders = useList<OrderListItem>('/orders', query)
  const { sort: _s, dir: _d, ...filterOnly } = query
  const totals = useResource<OrderTotals>('/orders/totals', filterOnly)

  // Search: typed into the box, sent after a pause.
  const [search, setSearch] = useState(params.get('q') ?? '')
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) set({ q: search.trim() || null })
    }, 350)
    return () => clearTimeout(t)
  })

  const filterCount = [...PASSED, 'method', 'paymentTypeId', 'provider'].filter(
    (k) => k !== 'q' && params.get(k),
  ).length

  const download = async () => {
    try {
      const body = await api.text(tenant.path('/orders/export'), query)
      const url = URL.createObjectURL(new Blob([body], { type: 'text/csv' }))
      const name = `orders${range.from ? `-${range.from}` : ''}${range.to && range.to !== range.from ? `-to-${range.to}` : ''}.csv`
      Object.assign(document.createElement('a'), { href: url, download: name }).click()
      URL.revokeObjectURL(url)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  const t = totals.data?.data
  return (
    <>
      <PageHeader
        title="Orders & tabs"
        description={`${store?.name ?? 'All stores'} · ${
          params.get('sort') ? 'sorted by the column with an arrow' : 'newest first'
        }`}
      />
      <PageBody>
        <Tabs value={view} onValueChange={(v) => set({ view: v === 'all' ? null : v })}>
          <TabsList className="flex-wrap">
            {Object.entries(VIEWS).map(([k, v]) => (
              <TabsTrigger key={k} value={k}>
                {v.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search orders"
            data-page-search
            placeholder="Number, tab, customer, tax document…"
            className="h-10 w-full sm:w-72"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Days"
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            value={preset ?? (params.get('from') || params.get('to') ? 'custom' : '')}
            onChange={(e) => {
              const p = e.target.value as Preset | ''
              if (p === 'custom')
                set({ range: 'custom', from: range.from ?? today, to: range.to ?? today })
              else set({ range: p || null, from: null, to: null })
            }}
          >
            <option value="">Any day</option>
            {Object.entries(PRESETS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
            <option value="custom">Custom…</option>
          </select>
          {preset === 'custom' && (
            <>
              <Input
                type="date"
                aria-label="From"
                className="h-10 w-40"
                value={params.get('from') ?? ''}
                onChange={(e) => set({ from: e.target.value || null })}
              />
              <Input
                type="date"
                aria-label="To"
                className="h-10 w-40"
                value={params.get('to') ?? ''}
                onChange={(e) => set({ to: e.target.value || null })}
              />
            </>
          )}
          <FiltersSheet params={params} set={set} fiscal={fiscal} count={filterCount} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="h-10">
                <Columns3 /> Columns
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Show</DropdownMenuLabel>
              {(Object.keys(COLUMNS) as Column[])
                .filter((c) => c !== 'fiscal' || fiscal)
                .map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c}
                    checked={columns.includes(c)}
                    onCheckedChange={(on) => toggle(c, on)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {COLUMNS[c]}
                  </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {tenant.can('MANAGER') && (
            <Button variant="outline" className="h-10" onClick={download}>
              <Download /> Export CSV
            </Button>
          )}
          {(filterCount > 0 || params.get('q') || preset) && (
            <Button
              variant="ghost"
              className="h-10"
              onClick={() => {
                setSearch('')
                setParams(view === 'all' ? {} : { view }, { replace: true })
              }}
            >
              <X /> Reset
            </Button>
          )}
        </div>

        {t && t.length > 0 && (
          <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border p-3 text-sm" data-totals>
            {t.map((x) => (
              <div key={x.currency} className="contents">
                <span>
                  <span className="text-muted-foreground">Orders </span>
                  <span className="font-medium tabular-nums">{x.count}</span>
                </span>
                <span>
                  <span className="text-muted-foreground">Sales </span>
                  <span className="font-medium tabular-nums">
                    {money(x.totalMinor, x.currency)}
                  </span>
                </span>
                <span>
                  <span className="text-muted-foreground">Tax </span>
                  <span className="tabular-nums">{money(x.taxMinor, x.currency)}</span>
                </span>
                <span>
                  <span className="text-muted-foreground">Tips </span>
                  <span className="tabular-nums">{money(x.tipMinor, x.currency)}</span>
                </span>
                <span>
                  <span className="text-muted-foreground">Refunds </span>
                  <span className="tabular-nums">{money(x.refundedMinor, x.currency)}</span>
                </span>
                <span>
                  <span className="text-muted-foreground">Net </span>
                  <span className="font-semibold tabular-nums">
                    {money(x.netMinor, x.currency)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}

        {orders.isPending ? (
          <Loading />
        ) : orders.error ? (
          <ErrorState error={orders.error} retry={() => orders.refetch()} />
        ) : orders.items.length === 0 ? (
          <EmptyState
            icon={<ReceiptText />}
            title="Nothing here"
            description="No orders match. Orders appear as they're rung up."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortHead label="#" sort="number" params={params} set={set} />
                  {has('opened') && (
                    <SortHead label="Opened" sort="opened" params={params} set={set} />
                  )}
                  {has('closed') && (
                    <SortHead label="Closed" sort="closed" params={params} set={set} />
                  )}
                  {has('tab') && <TableHead>Tab</TableHead>}
                  <TableHead>Status</TableHead>
                  {has('staff') && <TableHead>Staff</TableHead>}
                  {has('customer') && <TableHead>Customer</TableHead>}
                  {has('payment') && <TableHead>Payment</TableHead>}
                  {has('channel') && <TableHead>Sold on</TableHead>}
                  {has('fiscal') && fiscal && <TableHead>Tax document</TableHead>}
                  {has('refunded') && <TableHead className="text-right">Refunded</TableHead>}
                  {has('total') && (
                    <SortHead
                      label="Total"
                      sort="total"
                      params={params}
                      set={set}
                      className="text-right"
                    />
                  )}
                  {has('due') && <TableHead className="text-right">Due</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.items.map((o) => (
                  <TableRow key={o.id} className="cursor-pointer" onClick={() => navigate(o.id)}>
                    <TableCell className="font-medium">{o.number}</TableCell>
                    {has('opened') && (
                      <TableCell className="whitespace-nowrap">{when(o.openedAt)}</TableCell>
                    )}
                    {has('closed') && (
                      <TableCell className="whitespace-nowrap">
                        {when(o.completedAt ?? o.voidedAt)}
                      </TableCell>
                    )}
                    {has('tab') && (
                      <TableCell>
                        {o.tabName ?? '—'}
                        {o.tableName && o.tableName !== o.tabName && (
                          <span className="text-muted-foreground"> · {o.tableName}</span>
                        )}
                        {o.isTab && o.status === 'OPEN' && (
                          <span
                            className={`ml-2 text-xs ${tabAgeClass[tabAge(o.openedAt, now).level]}`}
                          >
                            {tabAge(o.openedAt, now).label}
                          </span>
                        )}
                      </TableCell>
                    )}
                    <TableCell>
                      <OrderStatusBadge status={o.status} isTab={o.isTab} />
                      <FulfillmentBadge fulfillment={o.fulfillment} />
                    </TableCell>
                    {has('staff') && <TableCell>{o.staffName ?? '—'}</TableCell>}
                    {has('customer') && (
                      <TableCell>{o.customerName ?? o.customerEmail ?? '—'}</TableCell>
                    )}
                    {has('payment') && (
                      <TableCell>
                        {o.paymentLabels.length ? o.paymentLabels.join(', ') : '—'}
                      </TableCell>
                    )}
                    {has('channel') && <TableCell>{o.channelName ?? 'In store'}</TableCell>}
                    {has('fiscal') && fiscal && (
                      <TableCell>
                        {o.fiscal ? (
                          <span className="flex flex-col gap-0.5">
                            <Badge variant={FISCAL_STATUS[o.fiscal.status].variant}>
                              {FISCAL_STATUS[o.fiscal.status].label}
                            </Badge>
                            <span className="font-mono text-xs text-muted-foreground">
                              {o.fiscal.number}
                            </span>
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                    )}
                    {has('refunded') && (
                      <TableCell className="text-right tabular-nums">
                        {o.refundedMinor > 0 ? money(o.refundedMinor, o.currency) : '—'}
                      </TableCell>
                    )}
                    {has('total') && (
                      <TableCell className="text-right tabular-nums">
                        {money(o.totalMinor, o.currency)}
                      </TableCell>
                    )}
                    {has('due') && (
                      <TableCell className="text-right tabular-nums">
                        {o.balanceDueMinor > 0 ? money(o.balanceDueMinor, o.currency) : '—'}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <LoadMore {...orders} />
          </>
        )}
      </PageBody>
    </>
  )
}
