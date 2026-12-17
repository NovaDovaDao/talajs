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

const AHEAD = [0, 1, 2, 3, 5, 7, 14]
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/**
 * A store's online orders: on or off (the pause switch), pickup hours, preparation and slots, how
 * many days ahead, and tips.
 */
export function OnlineSettings({ store }: { store: Store }) {
  const tenant = useTenant()
  const canEdit = tenant.can('MANAGER')
  const [hours, setHours] = useState<OnlineHours>(store.onlineHours)
  const [prep, setPrep] = useState(String(store.onlinePrepMinutes))
  const [slot, setSlot] = useState(String(store.onlineSlotMinutes))
  const [ahead, setAhead] = useState(String(store.onlineDaysAhead))
  const [tips, setTips] = useState(store.onlineTipPercents.join(', '))
  useEffect(() => {
    setHours(store.onlineHours)
    setPrep(String(store.onlinePrepMinutes))
    setSlot(String(store.onlineSlotMinutes))
    setAhead(String(store.onlineDaysAhead))
    setTips(store.onlineTipPercents.join(', '))
  }, [store])
  const save = useAction(
    (body: Record<string, unknown>, { api, tenant }) =>
      api.patch(tenant.path(`/stores/${store.id}`), body),
    { success: 'Online orders saved' },
  )
  const prepN = Number(prep)
  const slotN = Number(slot)
  const tipList = tips
    .split(/[,\s%]+/)
    .filter(Boolean)
    .map((t) => Number(t))
  const tipsValid =
    tipList.length <= 3 &&
    tipList.every((t) => Number.isInteger(t) && t >= 1 && t <= 100) &&
    new Set(tipList).size === tipList.length
  const valid =
    tipsValid &&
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
              Later pickup times are offered on this step (5–120).
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="online-ahead">Orders for</FieldLabel>
            <Select value={ahead} onValueChange={setAhead} disabled={!canEdit}>
              <SelectTrigger id="online-ahead" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AHEAD.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n === 0
                      ? 'Today only'
                      : n === 1
                        ? 'Today and tomorrow'
                        : `Up to ${n} days ahead`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>
              Orders for a later day are paid within a day and show in the kitchen on their day.
            </FieldDescription>
          </Field>
          <Field data-invalid={!tipsValid || undefined}>
            <FieldLabel htmlFor="online-tips">Tips (%)</FieldLabel>
            <Input
              id="online-tips"
              value={tips}
              placeholder="10, 15, 20"
              disabled={!canEdit}
              aria-invalid={!tipsValid || undefined}
              onChange={(e) => setTips(e.target.value)}
            />
            <FieldDescription>
              {tipsValid
                ? 'Up to three percentages to offer at checkout. Leave it empty to not ask.'
                : 'Use up to three different whole numbers from 1 to 100, like 10, 15, 20.'}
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
                  onlineDaysAhead: Number(ahead),
                  onlineTipPercents: tipList,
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
