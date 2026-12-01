import type { Item, ModifierGroup } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { Minus, Plus } from 'lucide-react'
import { useId, useState } from 'react'
import type { CartLine, CatalogIndex } from '../cart'
import { delta, money } from '../money'
import { OptionRows, Segmented } from './choices'
import { Panel } from './panel'

/** Up to this many options in a pick-one group show as segmented buttons. */
const SEGMENTED_MAX = 4

/** "Required" / "Pick 2" / "Optional" / "Optional, up to 3". */
export function selectionRule(g: Pick<ModifierGroup, 'minSelect' | 'maxSelect'>) {
  if (g.minSelect === 0) return g.maxSelect === 1 ? 'Optional' : `Optional, up to ${g.maxSelect}`
  if (g.minSelect === g.maxSelect) return g.minSelect === 1 ? 'Required' : `Pick ${g.minSelect}`
  return `Pick ${g.minSelect} to ${g.maxSelect}`
}

/** Choose a size, modifiers, quantity and note for one item. */
export function ItemSheet({
  item,
  index,
  onClose,
  onAdd,
}: {
  item: Item
  index: CatalogIndex
  onClose: () => void
  onAdd: (line: Omit<CartLine, 'key'>) => void
}) {
  const currency = index.currency
  const variants = index.liveVariants(item)
  const groups = index.groupsOf(item)
  const [variantId, setVariantId] = useState(variants[0]?.id ?? '')
  const [chosen, setChosen] = useState<string[]>([])
  const [quantity, setQuantity] = useState(1)
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const noteId = useId()

  const countIn = (g: ModifierGroup) => g.modifiers.filter((m) => chosen.includes(m.id)).length
  const missing = groups.filter((g) => countIn(g) < g.minSelect)
  const each =
    index.unitPrice(item, variantId) +
    groups
      .flatMap((g) => g.modifiers)
      .filter((m) => chosen.includes(m.id))
      .reduce((s, m) => s + m.priceDeltaMinor, 0)

  const pickOne = (g: ModifierGroup, id: string | null) =>
    setChosen([...chosen.filter((c) => !g.modifiers.some((m) => m.id === c)), ...(id ? [id] : [])])
  const toggle = (g: ModifierGroup, id: string) => {
    if (g.maxSelect === 1) return pickOne(g, chosen.includes(id) && g.minSelect === 0 ? null : id)
    if (chosen.includes(id)) return setChosen(chosen.filter((c) => c !== id))
    if (countIn(g) >= g.maxSelect) return // full: unpick one first
    setChosen([...chosen, id])
  }

  const add = () => {
    if (missing.length > 0 || !variantId) {
      setTried(true)
      document.getElementById(`group-${missing[0]?.id}`)?.scrollIntoView({ block: 'center' })
      return
    }
    onAdd({ itemId: item.id, variantId, modifierIds: chosen, quantity, note: note.trim() })
  }

  return (
    <Panel
      onOpenChange={(open) => !open && onClose()}
      title={item.name}
      description={item.description ?? undefined}
      footer={
        <Button
          size="touch"
          className="w-full"
          aria-disabled={missing.length > 0}
          data-blocked={missing.length > 0 || undefined}
          onClick={add}
        >
          {missing.length > 0
            ? `Choose ${missing[0]?.name}`
            : `Add ${quantity > 1 ? `${quantity} · ` : '· '}${money(Math.max(each, 0) * quantity, currency)}`}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        {variants.length > 1 && (
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">Size</h3>
            {variants.length <= SEGMENTED_MAX ? (
              <Segmented
                label="Size"
                value={variantId}
                onChange={(id) => id && setVariantId(id)}
                choices={variants.map((v) => ({
                  id: v.id,
                  label: v.name,
                  detail: money(index.unitPrice(item, v.id), currency),
                }))}
              />
            ) : (
              <OptionRows
                label="Size"
                multiple={false}
                selected={[variantId]}
                onToggle={setVariantId}
                choices={variants.map((v) => ({
                  id: v.id,
                  label: v.name,
                  detail: money(index.unitPrice(item, v.id), currency),
                }))}
              />
            )}
          </section>
        )}
        {groups.map((g) => {
          const options = g.modifiers.filter((m) => !m.archivedAt)
          const choices = options.map((m) => ({
            id: m.id,
            label: m.name,
            detail: delta(m.priceDeltaMinor, currency),
          }))
          const required = g.minSelect > 0
          const short = tried && countIn(g) < g.minSelect
          return (
            <section key={g.id} id={`group-${g.id}`} className="flex flex-col gap-2">
              <h3 className="flex items-center gap-2 font-medium">
                {g.name}
                {required ? (
                  <Badge variant={short ? 'destructive' : 'secondary'}>{selectionRule(g)}</Badge>
                ) : (
                  <span className="text-sm font-normal text-muted-foreground">
                    {selectionRule(g)}
                  </span>
                )}
              </h3>
              {g.maxSelect === 1 && options.length <= SEGMENTED_MAX ? (
                <Segmented
                  label={g.name}
                  choices={choices}
                  value={options.find((m) => chosen.includes(m.id))?.id ?? null}
                  onChange={(id) => pickOne(g, id)}
                  allowNone={!required}
                />
              ) : (
                <OptionRows
                  label={g.name}
                  choices={choices}
                  selected={chosen}
                  multiple={g.maxSelect > 1}
                  onToggle={(id) => toggle(g, id)}
                />
              )}
              {short && (
                <p className="text-sm text-destructive" role="alert">
                  Choose {g.minSelect === 1 ? 'one' : g.minSelect} to add this item.
                </p>
              )}
            </section>
          )
        })}
        <section className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">Quantity</h3>
            <div className="flex items-center gap-2">
              <Button
                size="icon-touch"
                variant="outline"
                aria-label="Fewer"
                disabled={quantity <= 1}
                onClick={() => setQuantity(Math.max(1, quantity - 1))}
              >
                <Minus />
              </Button>
              <output aria-live="polite" className="w-10 text-center text-lg tabular-nums">
                {quantity}
              </output>
              <Button
                size="icon-touch"
                variant="outline"
                aria-label="More"
                onClick={() => setQuantity(quantity + 1)}
              >
                <Plus />
              </Button>
            </div>
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-2">
            <label htmlFor={noteId} className="font-medium">
              Note
            </label>
            <Input
              id={noteId}
              className="h-12 text-base"
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Extra hot"
            />
          </div>
        </section>
      </div>
    </Panel>
  )
}
