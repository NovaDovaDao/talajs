import type {
  ClockEvent,
  ClockEventKind,
  Shift,
  ShiftFlag,
  Timecard,
  Timecards as TimecardsResponse,
} from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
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
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Plus,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Confirm } from '@/components/confirm'
import { FormDialog } from '@/components/form-dialog'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { money } from '@/lib/format'
import { errorMessage, useAction, useResource } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

// ── time in a store's time zone ─────────────────────────────────────────────

const KIND_LABEL: Record<ClockEventKind, string> = {
  CLOCK_IN: 'Clock in',
  BREAK_START: 'Break start',
  BREAK_END: 'Break end',
  CLOCK_OUT: 'Clock out',
}

const FLAG_LABEL: Record<ShiftFlag, string> = {
  OPEN_PAST_DAY_END: 'Still open after the day ended',
  TOO_LONG: 'Longer than the longest shift',
  OVERLAP: 'Overlaps another shift',
  OUT_WITHOUT_IN: 'Clock out without clock in',
  BREAK_OPEN: 'Break never ended',
}

const hours = (minutes: number) =>
  `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`

function parts(iso: string, timeZone: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute', string>
}

/** `HH:mm` in the store's time zone. */
const clock = (iso: string | null, tz: string) => {
  if (!iso) return '…'
  const p = parts(iso, tz)
  return `${p.hour}:${p.minute}`
}

/** `YYYY-MM-DDTHH:mm` in the store's time zone, for a datetime-local input. */
const toLocalInput = (iso: string, tz: string) => {
  const p = parts(iso, tz)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** A wall-clock time in `tz` (from a datetime-local input) as an ISO instant. */
function fromLocalInput(local: string, tz: string) {
  const guess = Date.parse(`${local}:00Z`)
  const offsetAt = (t: number) => {
    const p = parts(new Date(t).toISOString(), tz)
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t
  }
  let t = guess - offsetAt(guess)
  t = guess - offsetAt(t)
  return new Date(t).toISOString()
}

const weekday = (day: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(
    new Date(`${day}T12:00:00Z`),
  )

const shiftDay = (day: string, delta: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10)

// ── corrections ─────────────────────────────────────────────────────────────

function useStoreTz() {
  const tenant = useTenant()
  return (storeId: string) => tenant.stores.find((s) => s.id === storeId)?.timezone ?? 'UTC'
}

function FixDialog({ card, event }: { card: Timecard; event?: ClockEvent }) {
  const tenant = useTenant()
  const tz = useStoreTz()
  const defaultStore = event?.storeId ?? card.shifts.at(-1)?.storeId ?? tenant.storeId ?? ''
  const [storeId, setStoreId] = useState(defaultStore)
  const [kind, setKind] = useState<ClockEventKind>('CLOCK_OUT')
  const [at, setAt] = useState('')
  const [reason, setReason] = useState('')
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.post(
        tenant.path('/timecards/corrections'),
        event
          ? {
              action: 'adjust',
              eventId: event.id,
              at: fromLocalInput(at, tz(event.storeId)),
              reason,
            }
          : {
              action: 'add',
              staffProfileId: card.staff.id,
              storeId,
              kind,
              at: fromLocalInput(at, tz(storeId)),
              reason,
            },
      ),
    { success: 'Corrected. The original stays on record.' },
  )
  return (
    <FormDialog
      trigger={
        event ? (
          <Button size="sm" variant="ghost">
            Change
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <Plus /> Add punch
          </Button>
        )
      }
      title={
        event
          ? `Change ${card.staff.displayName}'s ${KIND_LABEL[event.kind].toLowerCase()}`
          : `Add a punch for ${card.staff.displayName}`
      }
      description="Corrections never overwrite: the original punch stays, struck through, with who changed it and why."
      onOpen={() => {
        setStoreId(defaultStore)
        setKind('CLOCK_OUT')
        setAt(event ? toLocalInput(event.at, tz(event.storeId)) : '')
        setReason('')
      }}
      pending={save.isPending}
      disabled={!at || (!event && !storeId)}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      {!event && (
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel>Punch</FieldLabel>
            <Select value={kind} onValueChange={(v) => setKind(v as ClockEventKind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(KIND_LABEL).map(([k, label]) => (
                  <SelectItem key={k} value={k}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {tenant.stores.length > 1 && (
            <Field>
              <FieldLabel>Store</FieldLabel>
              <Select value={storeId} onValueChange={setStoreId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {tenant.stores.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>
      )}
      <Field>
        <FieldLabel htmlFor="fix-at">Time</FieldLabel>
        <Input
          id="fix-at"
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
        <FieldDescription>
          In the store's time zone ({tz(event?.storeId ?? storeId)}).
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="fix-reason">Why</FieldLabel>
        <Input
          id="fix-reason"
          value={reason}
          maxLength={500}
          placeholder="Forgot to clock out"
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
    </FormDialog>
  )
}

function RemovePunch({ event, name }: { event: ClockEvent; name: string }) {
  const remove = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path('/timecards/corrections'), {
        action: 'void',
        eventId: event.id,
        reason: 'Mistaken punch',
      }),
    { success: 'Punch removed. It stays on record, struck through.' },
  )
  return (
    <Confirm
      trigger={
        <Button size="sm" variant="ghost">
          Remove
        </Button>
      }
      title={`Remove ${name}'s ${KIND_LABEL[event.kind].toLowerCase()}?`}
      description="Use this for a mistaken punch. It stays on record, struck through."
      confirmLabel="Remove"
      destructive
      onConfirm={() => remove.mutate()}
    />
  )
}

function ReopenButton({ card, date }: { card: Timecard; date: string }) {
  const [reason, setReason] = useState('')
  const reopen = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path('/timecards/reopen'), {
        date,
        staffProfileId: card.staff.id,
        reason,
      }),
    { success: 'Reopened' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="ghost">
          Reopen
        </Button>
      }
      title={`Reopen ${card.staff.displayName}'s timecard?`}
      description="Corrections are possible again until it's approved again. The reopening is logged."
      submitLabel="Reopen"
      onOpen={() => setReason('')}
      pending={reopen.isPending}
      disabled={!reason.trim()}
      onSubmit={() =>
        reopen
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="re-reason">Why</FieldLabel>
        <Input id="re-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </FormDialog>
  )
}

// ── one person's timecard ───────────────────────────────────────────────────

function ShiftRows({ shift, multiStore }: { shift: Shift; multiStore: boolean }) {
  const tenant = useTenant()
  const tz = useStoreTz()(shift.storeId)
  return (
    <TableRow>
      <TableCell>{weekday(shift.businessDay)}</TableCell>
      {multiStore && (
        <TableCell>{tenant.stores.find((s) => s.id === shift.storeId)?.name ?? '…'}</TableCell>
      )}
      <TableCell className="tabular-nums">
        {clock(shift.startAt, tz)} – {shift.endAt ? clock(shift.endAt, tz) : 'open'}
      </TableCell>
      <TableCell className="tabular-nums">
        {shift.breakMinutes ? `${shift.breakMinutes} min` : '—'}
      </TableCell>
      <TableCell className="tabular-nums">{hours(shift.workedMinutes)}</TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          {shift.flags.map((f) => (
            <Badge key={f} variant="destructive">
              {FLAG_LABEL[f]}
            </Badge>
          ))}
        </div>
      </TableCell>
    </TableRow>
  )
}

function Punches({ card, editable }: { card: Timecard; editable: boolean }) {
  const tz = useStoreTz()
  if (card.events.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">Punches</h4>
      <ul className="flex flex-col text-sm">
        {card.events
          .filter((e) => !e.voids)
          .map((e) => (
            <li key={e.id} className="flex items-center gap-2">
              <span
                className={e.superseded ? 'text-muted-foreground line-through' : 'tabular-nums'}
              >
                {weekday(toLocalInput(e.at, tz(e.storeId)).slice(0, 10))}{' '}
                {clock(e.at, tz(e.storeId))} · {KIND_LABEL[e.kind]}
              </span>
              {e.source === 'CORRECTION' && (
                <span className="text-xs text-muted-foreground">
                  corrected{e.reason ? `: ${e.reason}` : ''}
                </span>
              )}
              {editable && !e.superseded && (
                <span className="ml-auto flex gap-1">
                  <FixDialog card={card} event={e} />
                  <RemovePunch event={e} name={card.staff.displayName} />
                </span>
              )}
            </li>
          ))}
      </ul>
    </div>
  )
}

function CardRow({
  card,
  date,
  manage,
  seesPay,
}: {
  card: Timecard
  date: string
  manage: boolean
  seesPay: boolean
}) {
  const tenant = useTenant()
  const [open, setOpen] = useState(card.flags > 0)
  const approve = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path('/timecards/approve'), { date, staffProfileIds: [card.staff.id] }),
    { success: `${card.staff.displayName}'s hours approved` },
  )
  const locked = card.status === 'APPROVED'
  const multiStore = tenant.stores.length > 1
  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <button
          type="button"
          className="flex items-center gap-2 text-left font-medium"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          <ChevronDown className={`size-4 transition-transform ${open ? '' : '-rotate-90'}`} />
          {card.staff.displayName}
        </button>
        {card.status === 'APPROVED' ? (
          <Badge variant="secondary">Approved</Badge>
        ) : card.status === 'REOPENED' ? (
          <Badge variant="outline">Reopened</Badge>
        ) : null}
        {card.flags > 0 && <Badge variant="destructive">{card.flags} to check</Badge>}
        <span className="ml-auto flex items-center gap-4 text-sm tabular-nums">
          <span>
            {card.shifts.length} {card.shifts.length === 1 ? 'shift' : 'shifts'}
          </span>
          <span title="Breaks">{hours(card.breakMinutes)} break</span>
          <span className="font-semibold">{hours(card.workedMinutes)} h</span>
          {seesPay && card.pay && <span>{money(card.pay.grossMinor, card.pay.currency)}</span>}
        </span>
        {manage && (
          <span className="flex gap-1">
            {locked ? (
              <ReopenButton card={card} date={date} />
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={approve.isPending || card.shifts.length === 0}
                onClick={() => approve.mutate()}
              >
                Approve
              </Button>
            )}
          </span>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-3 border-t p-3">
          {card.shifts.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  {multiStore && <TableHead>Store</TableHead>}
                  <TableHead>Time</TableHead>
                  <TableHead>Break</TableHead>
                  <TableHead>Worked</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {card.shifts.map((s) => (
                  <ShiftRows key={s.id} shift={s} multiStore={multiStore} />
                ))}
              </TableBody>
            </Table>
          )}
          <Punches card={card} editable={manage && !locked} />
          {manage && !locked && (
            <div>
              <FixDialog card={card} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── pages ───────────────────────────────────────────────────────────────────

const PERIOD_LABEL = { WEEKLY: 'Week', BIWEEKLY: 'Two weeks', SEMI_MONTHLY: 'Half month' }

function TimecardsView({ mine }: { mine: boolean }) {
  const tenant = useTenant()
  const { api } = useApp()
  const [date, setDate] = useState<string | undefined>(undefined)
  const query = {
    date,
    ...(mine && tenant.staffProfileId ? { staffProfileId: tenant.staffProfileId } : {}),
  }
  const cards = useResource<TimecardsResponse>('/timecards', query)
  const manage = !mine && tenant.can('MANAGER')
  const approveAll = useAction(
    (day: string, { api, tenant }) => api.post(tenant.path('/timecards/approve'), { date: day }),
    { success: 'Everyone approved' },
  )
  const data = cards.data
  const period = data?.periodStart ?? ''
  const pending =
    data?.timecards.filter((c) => c.status !== 'APPROVED' && c.shifts.length > 0) ?? []
  const seesPay = data?.timecards.some((c) => c.pay) ?? false

  async function exportCsv() {
    try {
      const csv = await api.text(tenant.path('/timecards/export'), { date: period })
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `timecards-${data?.periodStart}-${data?.periodEnd}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <>
      <PageHeader
        title={mine ? 'My hours' : 'Timecards'}
        description={
          mine
            ? 'Your shifts and hours for the pay period. If something looks wrong, ask a manager to fix it.'
            : 'Hours by pay period. Check the flagged shifts, fix punches, then approve and export for payroll.'
        }
        actions={
          manage &&
          data && (
            <>
              <Button variant="outline" onClick={exportCsv}>
                <Download /> Export CSV
              </Button>
              <Confirm
                trigger={<Button disabled={pending.length === 0}>Approve all</Button>}
                title={
                  pending.length === 1
                    ? 'Approve 1 timecard?'
                    : `Approve ${pending.length} timecards?`
                }
                description="Approved hours are locked: corrections need a reopen, which is logged. Open shifts must be closed first."
                confirmLabel="Approve all"
                onConfirm={() => approveAll.mutate(period)}
              />
            </>
          )
        }
      />
      <PageBody>
        <div className="flex items-center gap-2">
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Previous period"
            disabled={!data}
            onClick={() => data && setDate(shiftDay(data.periodStart, -1))}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-56 text-center text-sm font-medium">
            {data
              ? `${PERIOD_LABEL[data.payPeriod]}: ${weekday(data.periodStart)} – ${weekday(data.periodEnd)}`
              : '…'}
          </span>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Next period"
            disabled={!data}
            onClick={() => data && setDate(shiftDay(data.periodEnd, 1))}
          >
            <ChevronRight />
          </Button>
          {date && (
            <Button size="sm" variant="ghost" onClick={() => setDate(undefined)}>
              Current period
            </Button>
          )}
        </div>
        {cards.isPending ? (
          <Loading />
        ) : cards.error ? (
          <ErrorState error={cards.error} retry={() => cards.refetch()} />
        ) : cards.data.timecards.length === 0 ? (
          <EmptyState
            icon={<ClipboardList />}
            title="No hours in this period"
            description={
              mine
                ? 'Clock in at the register with your PIN.'
                : 'People clock in at the register with their PIN. Add them on the Staff page.'
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {cards.data.timecards.map((c) => (
              <CardRow key={c.staff.id} card={c} date={period} manage={manage} seesPay={seesPay} />
            ))}
          </div>
        )}
        {manage && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Wrench className="size-3" /> Tala stops at approved hours. Payroll, deductions,
            overtime rules and tips happen in your payroll tool, from the export.
          </p>
        )}
      </PageBody>
    </>
  )
}

export const Timecards = () => <TimecardsView mine={false} />
export const MyHours = () => <TimecardsView mine />
