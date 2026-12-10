import { adjustPrice, type Category, type Item } from '@talajs/contracts'
import { Checkbox } from '@talajs/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { useState } from 'react'
import { money } from '@/lib/format'
import { useAction } from '@/lib/queries'
import { FormDialog } from './form-dialog'

const ALL = '__all__'

interface Row {
  variantId: string
  label: string
  fromMinor: number
  currency: string
}

/** Every live variant: "Latte · 12oz", or "Espresso" when the item has one. */
function rowsOf(items: Item[], categoryId: string): Row[] {
  return items
    .filter((i) => !i.archivedAt && (categoryId === ALL || i.categoryIds.includes(categoryId)))
    .flatMap((i) => {
      const live = i.variants.filter((v) => !v.archivedAt)
      return live.map((v) => ({
        variantId: v.id,
        label: live.length > 1 ? `${i.name} · ${v.name}` : i.name,
        fromMinor: v.priceMinor,
        currency: v.currency,
      }))
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** `YYYY-MM-DDTHH:mm` for a datetime-local input, an hour from now on the hour. */
const nextHour = () => {
  const d = new Date(Date.now() + 3_600_000)
  d.setMinutes(0, 0, 0)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`
}

/**
 * Raise or lower many prices at once (a category, or the whole menu) by a percentage or an
 * amount, rounded to a step, now or at a set time. Shows every new price before saving.
 */
export function PriceChangeDialog({
  items,
  categories,
  trigger,
}: {
  items: Item[]
  categories: Category[]
  trigger: React.ReactNode
}) {
  const [categoryId, setCategoryId] = useState(ALL)
  const [direction, setDirection] = useState<'up' | 'down'>('up')
  const [kind, setKind] = useState<'PERCENT' | 'AMOUNT'>('PERCENT')
  const [value, setValue] = useState('5')
  const [roundTo, setRoundTo] = useState('5')
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(nextHour)
  const [name, setName] = useState('')
  const [skipped, setSkipped] = useState<Set<string>>(new Set())

  const rows = rowsOf(items, categoryId)
  const amount = Number(value)
  const sign = direction === 'up' ? 1 : -1
  const newPrice = (r: Row) =>
    adjustPrice(
      r.fromMinor,
      kind === 'PERCENT'
        ? { kind, bps: sign * Math.round(amount * 100) }
        : { kind, minor: sign * Math.round(amount * 100) },
      Number(roundTo),
    )
  // Only prices that actually change.
  const changes = rows.flatMap((r) => {
    if (skipped.has(r.variantId)) return []
    const priceMinor = newPrice(r)
    return priceMinor === r.fromMinor ? [] : [{ variantId: r.variantId, priceMinor }]
  })
  const atDate = new Date(at)
  const valid =
    Number.isFinite(amount) &&
    amount > 0 &&
    changes.length > 0 &&
    changes.length <= 1000 &&
    (when === 'now' || (!Number.isNaN(atDate.getTime()) && atDate.getTime() > Date.now()))

  const save = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path('/price-changes'), {
        name:
          name.trim() ||
          `${direction === 'up' ? 'Up' : 'Down'} ${kind === 'PERCENT' ? `${amount}%` : amount}${categoryId === ALL ? '' : ` on ${categories.find((c) => c.id === categoryId)?.name ?? ''}`}`,
        effectiveAt: when === 'now' ? null : atDate.toISOString(),
        changes,
      }),
    { success: when === 'now' ? 'Prices changed' : 'Price change scheduled' },
  )

  return (
    <FormDialog
      trigger={trigger}
      title="Change prices"
      description="Raise or lower many prices at once. Registers pick up the new prices as they sync."
      className="sm:max-w-2xl"
      submitLabel={when === 'now' ? `Change ${changes.length} prices` : 'Schedule'}
      onOpen={() => {
        setSkipped(new Set())
        setAt(nextHour())
        setName('')
      }}
      pending={save.isPending}
      disabled={!valid}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem_7rem_6rem]">
        <Field>
          <FieldLabel htmlFor="pc-cat">Items</FieldLabel>
          <Select value={categoryId} onValueChange={setCategoryId}>
            <SelectTrigger id="pc-cat">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>The whole menu</SelectItem>
              {categories
                .filter((c) => !c.archivedAt)
                .map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="pc-dir">Change</FieldLabel>
          <Select value={direction} onValueChange={(v) => setDirection(v as 'up' | 'down')}>
            <SelectTrigger id="pc-dir">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="up">Raise by</SelectItem>
              <SelectItem value="down">Lower by</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="pc-value">{kind === 'PERCENT' ? 'Percent' : 'Amount'}</FieldLabel>
          <Input
            id="pc-value"
            type="number"
            min={0}
            step="0.01"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pc-kind">As</FieldLabel>
          <Select value={kind} onValueChange={(v) => setKind(v as 'PERCENT' | 'AMOUNT')}>
            <SelectTrigger id="pc-kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="PERCENT">%</SelectItem>
              <SelectItem value="AMOUNT">Amount</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="pc-round">Round to the nearest</FieldLabel>
          <Select value={roundTo} onValueChange={setRoundTo}>
            <SelectTrigger id="pc-round">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">0.01</SelectItem>
              <SelectItem value="5">0.05</SelectItem>
              <SelectItem value="10">0.10</SelectItem>
              <SelectItem value="25">0.25</SelectItem>
              <SelectItem value="50">0.50</SelectItem>
              <SelectItem value="100">1.00</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="pc-when">When</FieldLabel>
          <Select value={when} onValueChange={(v) => setWhen(v as 'now' | 'later')}>
            <SelectTrigger id="pc-when">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="now">Now</SelectItem>
              <SelectItem value="later">At a set time</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {when === 'later' && (
          <Field>
            <FieldLabel htmlFor="pc-at">From</FieldLabel>
            <Input
              id="pc-at"
              type="datetime-local"
              value={at}
              onChange={(e) => setAt(e.target.value)}
            />
          </Field>
        )}
      </div>
      {when === 'later' && (
        <FieldDescription>
          It applies within about ten minutes of that time. You can cancel it until then.
        </FieldDescription>
      )}
      <Field>
        <FieldLabel htmlFor="pc-name">Name (optional)</FieldLabel>
        <Input
          id="pc-name"
          value={name}
          maxLength={100}
          placeholder="Spring menu"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <div className="max-h-72 overflow-y-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead>Item</TableHead>
              <TableHead className="text-right">Now</TableHead>
              <TableHead className="text-right">New</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const off = skipped.has(r.variantId)
              const next = newPrice(r)
              return (
                <TableRow key={r.variantId} className={off ? 'opacity-50' : ''}>
                  <TableCell>
                    <Checkbox
                      checked={!off}
                      aria-label={`Change ${r.label}`}
                      onCheckedChange={(on) => {
                        const nextSkipped = new Set(skipped)
                        if (on) nextSkipped.delete(r.variantId)
                        else nextSkipped.add(r.variantId)
                        setSkipped(nextSkipped)
                      }}
                    />
                  </TableCell>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {money(r.fromMinor, r.currency)}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {off ? '—' : money(next, r.currency)}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </FormDialog>
  )
}
