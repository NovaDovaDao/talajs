import type { OnlineHours, Store } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import { Switch } from '@talajs/ui/components/switch'
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useAction } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A store's online orders: on or off (the pause switch), pickup hours, preparation and slots. */
export function OnlineSettings({ store }: { store: Store }) {
  const tenant = useTenant()
  const canEdit = tenant.can('MANAGER')
  const [hours, setHours] = useState<OnlineHours>(store.onlineHours)
  const [prep, setPrep] = useState(String(store.onlinePrepMinutes))
  const [slot, setSlot] = useState(String(store.onlineSlotMinutes))
  useEffect(() => {
    setHours(store.onlineHours)
    setPrep(String(store.onlinePrepMinutes))
    setSlot(String(store.onlineSlotMinutes))
  }, [store])
  const save = useAction(
    (body: Record<string, unknown>, { api, tenant }) =>
      api.patch(tenant.path(`/stores/${store.id}`), body),
    { success: 'Online orders saved' },
  )
  const prepN = Number(prep)
  const slotN = Number(slot)
  const valid =
    Number.isInteger(prepN) &&
    prepN >= 0 &&
    prepN <= 240 &&
    Number.isInteger(slotN) &&
    slotN >= 5 &&
    slotN <= 120 &&
    hours.every((h) => h.until > h.from)
  const setRow = (i: number, patch: Partial<OnlineHours[number]>) =>
    setHours(hours.map((h, j) => (j === i ? { ...h, ...patch } : h)))

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-3">
          Online orders
          <Switch
            checked={store.onlineOrders}
            disabled={!canEdit || save.isPending}
            aria-label="Taking online orders"
            onCheckedChange={(on) => save.mutate({ onlineOrders: on })}
          />
          <span className="text-sm font-normal text-muted-foreground">
            {store.onlineOrders ? 'Taking orders' : 'Paused'}
          </span>
        </CardTitle>
        <CardDescription>
          Orders from your{' '}
          <Link to="../../channels" relative="path" className="underline">
            online channels
          </Link>
          , paid online and picked up here. Times are in {store.timezone}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Field>
          <FieldLabel>Pickup hours</FieldLabel>
          {hours.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No hours yet: add when orders can be picked up.
            </p>
          )}
          {hours.map((h, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select
                value={String(h.day)}
                disabled={!canEdit}
                onValueChange={(v) => setRow(i, { day: Number(v) })}
              >
                <SelectTrigger className="w-36" aria-label="Day">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DAYS.map((d, n) => (
                    <SelectItem key={d} value={String(n)}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="time"
                className="w-32"
                aria-label="From"
                value={h.from}
                disabled={!canEdit}
                onChange={(e) => setRow(i, { from: e.target.value })}
              />
              <span className="text-sm text-muted-foreground">to</span>
              <Input
                type="time"
                className="w-32"
                aria-label="Until"
                value={h.until}
                disabled={!canEdit}
                onChange={(e) => setRow(i, { until: e.target.value })}
              />
              {canEdit && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Remove these hours"
                  onClick={() => setHours(hours.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              )}
              {h.until <= h.from && (
                <span className="text-sm text-destructive">Must end after it starts</span>
              )}
            </div>
          ))}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const last = hours.at(-1)
                  setHours([
                    ...hours,
                    last
                      ? { ...last, day: (last.day + 1) % 7 }
                      : { day: 1, from: '08:00', until: '17:00' },
                  ])
                }}
              >
                <Plus /> Add hours
              </Button>
              {hours.length === 1 && hours[0] && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const first = hours[0]
                    if (first) setHours(DAYS.map((_, day) => ({ ...first, day })))
                  }}
                >
                  Same every day
                </Button>
              )}
            </div>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="online-prep">Preparation (minutes)</FieldLabel>
            <Input
              id="online-prep"
              inputMode="numeric"
              value={prep}
              disabled={!canEdit}
              onChange={(e) => setPrep(e.target.value)}
            />
            <FieldDescription>
              "As soon as possible" is ready about this long after payment.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="online-slot">Pickup times every (minutes)</FieldLabel>
            <Input
              id="online-slot"
              inputMode="numeric"
              value={slot}
              disabled={!canEdit}
              onChange={(e) => setSlot(e.target.value)}
            />
            <FieldDescription>
              Later-today pickup times are offered on this step (5–120).
            </FieldDescription>
          </Field>
        </div>
        {canEdit && (
          <div>
            <Button
              disabled={!valid || save.isPending}
              onClick={() =>
                save.mutate({
                  onlineHours: hours,
                  onlinePrepMinutes: prepN,
                  onlineSlotMinutes: slotN,
                })
              }
            >
              Save online orders
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
