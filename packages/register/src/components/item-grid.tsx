import { type Category, type Item, imageSrc } from '@talajs/contracts'
import { Input } from '@talajs/ui/components/input'
import { Search, X } from 'lucide-react'
import type { CatalogIndex } from '../cart'
import { useTap } from '../hooks/use-tap'
import { money } from '../money'

export const ALL = '__all__'

/** Category chips in one row that scrolls sideways, and a search that filters as you type. */
export function ItemFilters({
  categories,
  category,
  onCategory,
  search,
  onSearch,
}: {
  categories: Category[]
  category: string
  onCategory: (id: string) => void
  search: string
  onSearch: (q: string) => void
}) {
  const chips = [{ id: ALL, name: 'All' }, ...categories.filter((c) => !c.archivedAt)]
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          data-page-search
          aria-label="Find an item"
          placeholder="Find an item"
          className="h-11 pr-11 pl-10 text-base"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            className="absolute top-1/2 right-0 flex size-11 -translate-y-1/2 items-center justify-center text-muted-foreground"
            onClick={() => onSearch('')}
          >
            <X className="size-5" />
          </button>
        )}
      </div>
      <div
        role="tablist"
        aria-label="Categories"
        className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={category === c.id}
            onClick={() => onCategory(c.id)}
            className={`h-11 shrink-0 rounded-full border px-4 text-sm font-medium whitespace-nowrap transition focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none ${category === c.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-accent'}`}
          >
            {c.name}
          </button>
        ))}
      </div>
    </div>
  )
}

/** One item. Adds only on a deliberate tap: a scroll or a long press that starts here never does. */
export function ItemTile({
  item,
  index,
  flashing,
  onTap,
  onLongPress,
  compact = false,
}: {
  item: Item
  index: CatalogIndex
  flashing: boolean
  onTap: () => void
  onLongPress?: (() => void) | undefined
  compact?: boolean
}) {
  const tap = useTap(onTap, onLongPress)
  const soldOut = index.soldOut(item)
  const live = index.liveVariants(item)
  const from = Math.min(...live.map((v) => index.unitPrice(item, v.id)))
  const picture = item.images?.[0]
  return (
    <button
      type="button"
      data-item={item.id}
      {...tap}
      aria-label={soldOut ? `${item.name}, sold out` : undefined}
      className={`flex touch-manipulation flex-col justify-between rounded-xl border bg-card p-3 text-left select-none transition-colors [-webkit-touch-callout:none] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none ${compact ? 'min-h-16 w-36 shrink-0' : 'min-h-24'} ${flashing ? 'border-primary bg-primary/15' : soldOut ? 'border-dashed opacity-60' : 'hover:bg-accent'}`}
    >
      <span className="flex items-start justify-between gap-2">
        <span className={`line-clamp-2 font-medium leading-snug ${soldOut ? 'line-through' : ''}`}>
          {item.name}
        </span>
        {picture && !compact && (
          <img
            src={imageSrc(picture, 96)}
            srcSet={`${imageSrc(picture, 96)} 1x, ${imageSrc(picture, 192)} 2x`}
            alt=""
            loading="lazy"
            draggable={false}
            // Pictures are extras: offline or missing, the tile reads the same without one.
            onError={(e) => {
              e.currentTarget.hidden = true
            }}
            className="size-12 shrink-0 rounded-md object-cover"
          />
        )}
      </span>
      <span className="text-sm text-muted-foreground tabular-nums">
        {soldOut ? (
          <span className="font-medium text-destructive">Sold out</span>
        ) : (
          <>
            {live.length > 1 ? 'from ' : ''}
            {money(from, index.currency)}
          </>
        )}
      </span>
    </button>
  )
}

export function ItemGrid({
  items,
  index,
  flashing,
  onTap,
  onLongPress,
}: {
  items: Item[]
  index: CatalogIndex
  flashing: string | null
  onTap: (item: Item) => void
  onLongPress?: ((item: Item) => void) | undefined
}) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
      {items.map((item) => (
        <ItemTile
          key={item.id}
          item={item}
          index={index}
          flashing={flashing === item.id}
          onTap={() => onTap(item)}
          onLongPress={onLongPress && (() => onLongPress(item))}
        />
      ))}
    </div>
  )
}

/** The most sold items, one row that scrolls sideways. */
export function Favourites({
  items,
  index,
  flashing,
  onTap,
  onLongPress,
}: {
  items: Item[]
  index: CatalogIndex
  flashing: string | null
  onTap: (item: Item) => void
  onLongPress?: ((item: Item) => void) | undefined
}) {
  if (items.length === 0) return null
  return (
    <section aria-label="Popular" className="flex flex-col gap-2">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Popular</h2>
      <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item) => (
          <ItemTile
            key={item.id}
            item={item}
            index={index}
            compact
            flashing={flashing === item.id}
            onTap={() => onTap(item)}
            onLongPress={onLongPress && (() => onLongPress(item))}
          />
        ))}
      </div>
    </section>
  )
}
