import type { Category, Item, PriceChange, StoreItem, TaxRate } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@talajs/ui/components/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import { Switch } from '@talajs/ui/components/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { CalendarClock, LayoutGrid, Pin, PinOff, Plus, Search, Tags } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { ArchivedBadge } from '@/components/archive'
import { PageBody, PageHeader } from '@/components/page'
import { PriceChangeDialog } from '@/components/price-change-dialog'
import { EmptyState, ErrorState, Loading, LoadMore } from '@/components/states'
import { money } from '@/lib/format'
import { useAction, useAll, useList, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'
import { bpsToPercent } from './tax-rates'

const ALL = '__all__'

export function priceRange(item: Item) {
  const live = item.variants.filter((v) => !v.archivedAt)
  if (live.length === 0) return '—'
  const prices = live.map((v) => v.priceMinor)
  const [min, max] = [Math.min(...prices), Math.max(...prices)]
  const currency = live[0]?.currency ?? 'USD'
  return min === max ? money(min, currency) : `${money(min, currency)} – ${money(max, currency)}`
}

/**
 * Sold out at the current store, in one click: the register stops offering it until it's back.
 * Anyone on the team can switch it. The price override is kept as it was.
 */
function SellingSwitch({
  item,
  storeId,
  storeName,
  setting,
  canEdit,
}: {
  item: Item
  storeId: string
  storeName: string
  setting: StoreItem | undefined
  canEdit: boolean
}) {
  const available = setting?.available ?? true
  const put = useAction(
    (next: boolean, { api, tenant }) =>
      api
        .put(tenant.path(`/stores/${storeId}/items/${item.id}/availability`), {
          available: next,
        })
        .then(() => next),
    { success: (next: boolean) => (next ? `${item.name} is back on` : `${item.name} is sold out`) },
  )
  if (!canEdit) {
    return available ? null : <Badge variant="destructive">Sold out</Badge>
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: stops the row's click, not a control
    // biome-ignore lint/a11y/useKeyWithClickEvents: the switch inside handles the keyboard
    <span className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
      <Switch
        checked={available}
        disabled={put.isPending}
        aria-label={`${item.name} on sale at ${storeName}`}
        onCheckedChange={(v) => put.mutate(v)}
      />
      {!available && <span className="text-sm text-destructive">Sold out</span>}
    </span>
  )
}

/** Pinned items come first in the register's Popular row at this store (managers). */
function PinButton({
  item,
  storeId,
  setting,
}: {
  item: Item
  storeId: string
  setting: StoreItem | undefined
}) {
  const pinned = setting?.pinned ?? false
  const put = useAction(
    (_: void, { api, tenant }) =>
      api.put(tenant.path(`/stores/${storeId}/items/${item.id}`), {
        available: setting?.available ?? true,
        priceOverrideMinor: setting?.priceOverrideMinor ?? null,
        pinned: !pinned,
      }),
    { success: pinned ? `${item.name} unpinned` : `${item.name} pinned to Popular` },
  )
  return (
    <Button
      size="icon-sm"
      variant={pinned ? 'secondary' : 'ghost'}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${item.name}` : `Pin ${item.name} to Popular`}
      title={pinned ? 'Pinned to Popular on the register' : 'Pin to Popular on the register'}
      disabled={put.isPending}
      onClick={(e) => {
        e.stopPropagation()
        put.mutate()
      }}
    >
      {pinned ? <PinOff /> : <Pin />}
    </Button>
  )
}

/** Price changes waiting for their time, to cancel if plans change (managers). */
function ScheduledPriceChanges() {
  const scheduled = useAll<PriceChange>('/price-changes', { status: 'SCHEDULED' })
  const cancel = useAction(
    (id: string, { api, tenant }) => api.del(tenant.path(`/price-changes/${id}`)),
    { success: 'Price change canceled' },
  )
  const list = scheduled.data ?? []
  if (list.length === 0) return null
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      {list.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
          <CalendarClock className="size-4 text-muted-foreground" />
          <span className="font-medium">{c.name}</span>
          <span className="text-muted-foreground">
            {c.changes.length} prices, from{' '}
            {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
              new Date(c.effectiveAt),
            )}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(c.id)}
          >
            Cancel
          </Button>
        </div>
      ))}
    </div>
  )
}

export function Items() {
  const tenant = useTenant()
  const navigate = useNavigate()
  const [categoryId, setCategoryId] = useState(ALL)
  const [showArchived, setShowArchived] = useState(false)
  const [q, setQ] = useState('')
  const search = useDeferredValue(q.trim())
  const items = useList<Item>('/items', {
    includeArchived: showArchived,
    categoryId: categoryId === ALL ? undefined : categoryId,
    q: search || undefined,
  })
  const store = tenant.stores.find((s) => s.id === tenant.storeId)
  const storeItems = useResource<{ data: StoreItem[] }>(store ? `/stores/${store.id}/items` : null)
  const setting = new Map((storeItems.data?.data ?? []).map((s) => [s.itemId, s]))
  const categories = useAll<Category>('/categories')
  // Every item, for changing prices across the menu (the list above is filtered and paged).
  const allItems = useAll<Item>('/items')
  const taxRates = useAll<TaxRate>('/tax-rates', { includeArchived: true })
  const catName = new Map((categories.data ?? []).map((c) => [c.id, c.name]))
  const rate = new Map((taxRates.data ?? []).map((r) => [r.id, r.rateBps]))

  return (
    <>
      <PageHeader
        title="Items"
        description="What you sell, with sizes (variants), modifiers and tax."
        actions={
          <>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger className="w-44" aria-label="Category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All categories</SelectItem>
                {(categories.data ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived
            </label>
            {tenant.can('MANAGER') && (
              <PriceChangeDialog
                items={allItems.data ?? []}
                categories={categories.data ?? []}
                trigger={
                  <Button variant="outline">
                    <Tags /> Change prices
                  </Button>
                }
              />
            )}
            {tenant.can('MANAGER') && (
              <Button asChild>
                <Link to="new">
                  <Plus /> New item
                </Link>
              </Button>
            )}
          </>
        }
      />
      <PageBody>
        {tenant.can('MANAGER') && <ScheduledPriceChanges />}
        <InputGroup className="max-w-sm">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search items"
            placeholder="Search items"
            data-page-search
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </InputGroup>
        {items.isPending ? (
          <Loading />
        ) : items.error ? (
          <ErrorState error={items.error} retry={() => items.refetch()} />
        ) : items.items.length === 0 && search ? (
          <EmptyState
            icon={<Search />}
            title="No items found"
            description={`Nothing on the menu matches "${search}".`}
          />
        ) : items.items.length === 0 ? (
          <EmptyState
            icon={<LayoutGrid />}
            title="No items yet"
            description="Add your first drink or pastry."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>Categories</TableHead>
                  <TableHead>Variants</TableHead>
                  <TableHead>Tax</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  {store && <TableHead>On sale at {store.name}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.items.map((item) => (
                  <TableRow
                    key={item.id}
                    className="cursor-pointer"
                    onClick={() => navigate(item.id)}
                  >
                    <TableCell className="font-medium">
                      {item.name} <ArchivedBadge archivedAt={item.archivedAt} />
                    </TableCell>
                    <TableCell className="flex flex-wrap gap-1">
                      {item.categoryIds.map((id) => (
                        <Badge key={id} variant="secondary">
                          {catName.get(id) ?? '…'}
                        </Badge>
                      ))}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {item.variants
                        .filter((v) => !v.archivedAt)
                        .map((v) => v.name)
                        .join(', ')}
                    </TableCell>
                    <TableCell>
                      {item.taxRateId && rate.has(item.taxRateId)
                        ? bpsToPercent(rate.get(item.taxRateId) ?? 0)
                        : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{priceRange(item)}</TableCell>
                    {store && (
                      <TableCell>
                        {!item.archivedAt && (
                          <span className="flex items-center gap-3">
                            <SellingSwitch
                              item={item}
                              storeId={store.id}
                              storeName={store.name}
                              setting={setting.get(item.id)}
                              canEdit={tenant.can('STAFF')}
                            />
                            {tenant.can('MANAGER') && (
                              <PinButton
                                item={item}
                                storeId={store.id}
                                setting={setting.get(item.id)}
                              />
                            )}
                          </span>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <LoadMore {...items} />
          </>
        )}
      </PageBody>
    </>
  )
}
