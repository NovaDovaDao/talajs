import type { FloorSection, FloorTable, FloorTableKind, Store } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Input } from '@talajs/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAction, useAll } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const KINDS: { value: FloorTableKind; label: string }[] = [
  { value: 'TABLE', label: 'Table' },
  { value: 'BOOTH', label: 'Booth' },
  { value: 'SEAT', label: 'Bar seat' },
]
const GRID_COLS = 8

/**
 * A store's floor (docs/design/tables.md): sections and their tables, with an optional spot on a
 * small grid so the register's floor looks like the room. Tables without a spot show as tiles.
 */
export function FloorEditor({ store }: { store: Store }) {
  const tenant = useTenant()
  const canEdit = tenant.can('MANAGER')
  const sections = useAll<FloorSection>('/floor-sections', { storeId: store.id })
  const tables = useAll<FloorTable>('/floor-tables', { storeId: store.id })
  const [name, setName] = useState('')
  const addSection = useAction(
    (body: { name: string; position: number }, { api, tenant }) =>
      api.post(tenant.path('/floor-sections'), { storeId: store.id, ...body }),
    { success: 'Section added', onSuccess: () => setName('') },
  )
  const list = [...(sections.data ?? [])].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tables</CardTitle>
        <CardDescription>
          Sections and tables for the register's floor. Give a table a spot on the grid to lay the
          floor out like the room; without one it shows as a tile.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {list.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No sections yet. Add one (the patio, the bar), then its tables.
          </p>
        )}
        {list.map((s) => (
          <SectionEditor
            key={s.id}
            section={s}
            tables={(tables.data ?? []).filter((t) => t.sectionId === s.id)}
            canEdit={canEdit}
          />
        ))}
        {canEdit && (
          <form
            className="flex max-w-md gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) addSection.mutate({ name: name.trim(), position: list.length })
            }}
          >
            <Input
              aria-label="New section name"
              placeholder="Patio"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" variant="outline" disabled={!name.trim() || addSection.isPending}>
              <Plus /> Add section
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  )
}

function SectionEditor({
  section,
  tables,
  canEdit,
}: {
  section: FloorSection
  tables: FloorTable[]
  canEdit: boolean
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: '', kind: 'TABLE' as FloorTableKind, seats: '2' })
  const rename = useAction((name: string, { api, tenant }) =>
    api.patch(tenant.path(`/floor-sections/${section.id}`), { name }),
  )
  const archive = useAction(
    (_: void, { api, tenant }) => api.del(tenant.path(`/floor-sections/${section.id}`)),
    { success: `${section.name} removed` },
  )
  const add = useAction(
    (body: Record<string, unknown>, { api, tenant }) =>
      api.post(tenant.path('/floor-tables'), { sectionId: section.id, ...body }),
    { onSuccess: () => setDraft((d) => ({ ...d, name: '' })) },
  )
  const update = useAction(({ id, ...body }: { id: string } & Record<string, unknown>, ctx) =>
    ctx.api.patch(ctx.tenant.path(`/floor-tables/${id}`), body),
  )
  const remove = useAction(
    (id: string, { api, tenant }) => api.del(tenant.path(`/floor-tables/${id}`)),
    { success: 'Table removed' },
  )
  const sorted = [...tables].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  const pick = sorted.find((t) => t.id === selected) ?? null
  const rows = Math.max(3, ...tables.map((t) => (t.grid ? t.grid.row + t.grid.h : 1)))
  const seats = Number(draft.seats)

  const at = (row: number, col: number) =>
    tables.find(
      (t) =>
        t.grid &&
        row >= t.grid.row &&
        row < t.grid.row + t.grid.h &&
        col >= t.grid.col &&
        col < t.grid.col + t.grid.w,
    )

  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        {canEdit ? (
          <Input
            aria-label="Section name"
            defaultValue={section.name}
            maxLength={60}
            className="max-w-xs font-medium"
            onBlur={(e) => {
              const v = e.target.value.trim()
              if (v && v !== section.name) rename.mutate(v)
            }}
          />
        ) : (
          <h3 className="font-medium">{section.name}</h3>
        )}
        <span className="flex-1 text-sm text-muted-foreground">
          {tables.length === 1 ? '1 table' : `${tables.length} tables`}
        </span>
        {canEdit && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${section.name}`}
            disabled={tables.length > 0 || archive.isPending}
            title={tables.length > 0 ? 'Remove its tables first' : undefined}
            onClick={() => archive.mutate()}
          >
            <Trash2 />
          </Button>
        )}
      </div>

      {sorted.length > 0 && (
        <ul className="flex flex-col divide-y text-sm">
          {sorted.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 py-2">
              <button
                type="button"
                className={`min-w-16 rounded px-2 py-1 text-left font-medium ${
                  selected === t.id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
                }`}
                aria-pressed={selected === t.id}
                onClick={() => setSelected(selected === t.id ? null : t.id)}
              >
                {t.name}
              </button>
              <span className="text-muted-foreground">
                {KINDS.find((k) => k.value === t.kind)?.label} · {t.seats}{' '}
                {t.seats === 1 ? 'seat' : 'seats'} ·{' '}
                {t.grid ? `row ${t.grid.row}, column ${t.grid.col}` : 'no spot'}
              </span>
              <span className="flex-1" />
              {canEdit && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${t.name}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(t.id)}
                >
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit && sorted.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {pick
              ? `Click a square to put ${pick.name} there.`
              : 'Pick a table above (or on the grid), then click a square to place it.'}
          </p>
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${GRID_COLS}, minmax(2.5rem, 1fr))` }}
            data-floor-editor
          >
            {Array.from({ length: rows * GRID_COLS }, (_, i) => {
              const row = Math.floor(i / GRID_COLS) + 1
              const col = (i % GRID_COLS) + 1
              const t = at(row, col)
              const start = t?.grid && t.grid.row === row && t.grid.col === col
              if (t && !start) return null
              return t?.grid ? (
                <button
                  key={t.id}
                  type="button"
                  aria-label={`${t.name}, row ${row}, column ${col}`}
                  className={`flex h-10 items-center justify-center rounded border text-xs font-medium ${
                    selected === t.id
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-primary/10'
                  }`}
                  style={{
                    gridRow: `${row} / span ${t.grid.h}`,
                    gridColumn: `${col} / span ${t.grid.w}`,
                    height: 'auto',
                    minHeight: '2.5rem',
                  }}
                  onClick={() => setSelected(selected === t.id ? null : t.id)}
                >
                  {t.name}
                </button>
              ) : (
                <button
                  key={`${row}-${col}`}
                  type="button"
                  aria-label={`Empty square, row ${row}, column ${col}`}
                  disabled={!pick || update.isPending}
                  className="h-10 rounded border border-dashed hover:bg-muted disabled:hover:bg-transparent"
                  style={{ gridRow: row, gridColumn: col }}
                  onClick={() =>
                    pick &&
                    update.mutate({
                      id: pick.id,
                      grid: {
                        row,
                        col,
                        w: Math.min(pick.grid?.w ?? 1, GRID_COLS - col + 1),
                        h: pick.grid?.h ?? 1,
                      },
                    })
                  }
                />
              )
            })}
          </div>
          {pick && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{pick.name}:</span>
              {pick.grid && (
                <>
                  <SizeSelect
                    label="Width"
                    value={pick.grid.w}
                    max={Math.min(6, GRID_COLS - pick.grid.col + 1)}
                    onChange={(w) =>
                      pick.grid && update.mutate({ id: pick.id, grid: { ...pick.grid, w } })
                    }
                  />
                  <SizeSelect
                    label="Height"
                    value={pick.grid.h}
                    max={6}
                    onChange={(h) =>
                      pick.grid && update.mutate({ id: pick.id, grid: { ...pick.grid, h } })
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => update.mutate({ id: pick.id, grid: null })}
                  >
                    Take off the grid
                  </Button>
                </>
              )}
              <SizeSelect
                label="Seats"
                value={pick.seats}
                max={20}
                onChange={(n) => update.mutate({ id: pick.id, seats: n })}
              />
            </div>
          )}
        </div>
      )}

      {canEdit && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!draft.name.trim() || !(seats >= 1 && seats <= 50)) return
            add.mutate({
              name: draft.name.trim(),
              kind: draft.kind,
              seats,
              position: tables.length,
            })
          }}
        >
          <Input
            aria-label={`New table in ${section.name}`}
            placeholder={draft.kind === 'SEAT' ? 'B1' : 'T1'}
            className="w-28"
            maxLength={40}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <Select
            value={draft.kind}
            onValueChange={(kind) =>
              setDraft({
                ...draft,
                kind: kind as FloorTableKind,
                seats: kind === 'SEAT' ? '1' : draft.seats,
              })
            }
          >
            <SelectTrigger className="w-32" aria-label="Kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {KINDS.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            aria-label="Seats"
            type="number"
            min={1}
            max={50}
            className="w-20"
            value={draft.seats}
            onChange={(e) => setDraft({ ...draft, seats: e.target.value })}
          />
          <Button type="submit" variant="outline" disabled={!draft.name.trim() || add.isPending}>
            <Plus /> Add table
          </Button>
        </form>
      )}
    </section>
  )
}

function SizeSelect({
  label,
  value,
  max,
  onChange,
}: {
  label: string
  value: number
  max: number
  onChange: (n: number) => void
}) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger size="sm" className="w-28" aria-label={label}>
        <span className="text-muted-foreground">{label}</span> <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Array.from({ length: Math.max(max, value) }, (_, i) => i + 1).map((n) => (
          <SelectItem key={n} value={String(n)}>
            {n}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
