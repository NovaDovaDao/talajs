import type { Membership, StaffProfile, Tenant } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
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
import { Switch } from '@talajs/ui/components/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { IdCard, KeyRound, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { ArchiveButton, ArchivedBadge } from '@/components/archive'
import { FormDialog } from '@/components/form-dialog'
import { MoneyInput } from '@/components/money-input'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { money } from '@/lib/format'
import { useAction, useAll, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const NO_MEMBER = 'none'

const memberName = (m: Membership) => m.displayName ?? m.email ?? m.subject

/** Today as YYYY-MM-DD in the browser's time zone (the API reads it as a business day). */
const localToday = () => new Intl.DateTimeFormat('en-CA').format(new Date())

function StoresField({
  storeIds,
  onChange,
}: {
  storeIds: string[]
  onChange: (ids: string[]) => void
}) {
  const tenant = useTenant()
  const stores =
    tenant.storeIds.length === 0
      ? tenant.stores
      : tenant.stores.filter((s) => tenant.storeIds.includes(s.id))
  return (
    <Field>
      <FieldLabel>Works at</FieldLabel>
      <div className="flex flex-col gap-2">
        {stores.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={storeIds.includes(s.id)}
              onCheckedChange={(v) =>
                onChange(v === true ? [...storeIds, s.id] : storeIds.filter((x) => x !== s.id))
              }
            />
            {s.name}
          </label>
        ))}
      </div>
    </Field>
  )
}

function ProfileDialog({
  profile,
  members,
  taken,
  trigger,
}: {
  profile?: StaffProfile
  members: Membership[]
  /** Member ids already linked to another profile. */
  taken: Set<string>
  trigger: React.ReactNode
}) {
  const tenant = useTenant()
  const [name, setName] = useState('')
  const [storeIds, setStoreIds] = useState<string[]>([])
  const [membershipId, setMembershipId] = useState<string>(NO_MEMBER)
  const save = useAction(
    (_: void, { api, tenant }) => {
      const body = {
        displayName: name.trim(),
        storeIds,
        membershipId: membershipId === NO_MEMBER ? null : membershipId,
      }
      return profile
        ? api.patch(tenant.path(`/staff/${profile.id}`), body)
        : api.post(tenant.path('/staff'), body)
    },
    { success: profile ? 'Saved' : 'Added. Set their PIN so they can clock in.' },
  )
  const linkable = members.filter(
    (m) => !m.revokedAt && (!taken.has(m.id) || m.id === profile?.membershipId),
  )
  return (
    <FormDialog
      trigger={trigger}
      title={profile ? `Edit ${profile.displayName}` : 'Add a person'}
      description="Someone who works shifts. They don't need to sign in: a PIN is enough to clock in at the register."
      onOpen={() => {
        setName(profile?.displayName ?? '')
        setStoreIds(
          profile?.storeIds ??
            (tenant.storeId ? [tenant.storeId] : tenant.stores.slice(0, 1).map((s) => s.id)),
        )
        setMembershipId(profile?.membershipId ?? NO_MEMBER)
      }}
      pending={save.isPending}
      disabled={!name.trim() || storeIds.length === 0}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="sp-name">Name</FieldLabel>
        <Input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <StoresField storeIds={storeIds} onChange={setStoreIds} />
      <Field>
        <FieldLabel>Signs in as</FieldLabel>
        <Select value={membershipId} onValueChange={setMembershipId}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_MEMBER}>Nobody (register only)</SelectItem>
            {linkable.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {memberName(m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>
          Link a team member so they see their own hours and can change their own PIN.
        </FieldDescription>
      </Field>
    </FormDialog>
  )
}

function PinDialog({ profile, length }: { profile: StaffProfile; length: number }) {
  const [pin, setPin] = useState('')
  const save = useAction(
    (_: void, { api, tenant }) => api.put(tenant.path(`/staff/${profile.id}/pin`), { pin }),
    { success: `PIN set for ${profile.displayName}` },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="ghost">
          <KeyRound /> {profile.hasPin ? 'Reset PIN' : 'Set PIN'}
        </Button>
      }
      title={`PIN for ${profile.displayName}`}
      description="Tell them their PIN in person. PINs identify who rang up a sale or clocked in; they are not passwords."
      submitLabel="Set PIN"
      onOpen={() => setPin('')}
      pending={save.isPending}
      disabled={pin.length !== length}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="sp-pin">PIN</FieldLabel>
        <Input
          id="sp-pin"
          inputMode="numeric"
          autoComplete="off"
          className="w-40"
          maxLength={length}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder={'•'.repeat(length)}
        />
        <FieldDescription>{length} digits, different from everyone else's here.</FieldDescription>
      </Field>
    </FormDialog>
  )
}

function PayRateDialog({ profile, currency }: { profile: StaffProfile; currency: string }) {
  const [rate, setRate] = useState<number | null>(null)
  const [from, setFrom] = useState(localToday())
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.put(tenant.path(`/staff/${profile.id}/pay-rate`), {
        rateMinor: rate ?? 0,
        currency: profile.payRate?.currency ?? currency,
        effectiveFrom: from,
      }),
    { success: 'Pay rate saved' },
  )
  const cur = profile.payRate?.currency ?? currency
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="ghost">
          Pay
        </Button>
      }
      title={`Pay rate for ${profile.displayName}`}
      description="Per hour, before deductions. A new rate applies to shifts from its start day on; earlier shifts keep the old rate."
      onOpen={() => {
        setRate(profile.payRate?.rateMinor ?? null)
        setFrom(localToday())
      }}
      pending={save.isPending}
      disabled={rate === null}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="sp-rate">Per hour ({cur})</FieldLabel>
        <MoneyInput id="sp-rate" value={rate} currency={cur} onChange={setRate} />
      </Field>
      <Field>
        <FieldLabel htmlFor="sp-from">From</FieldLabel>
        <Input
          id="sp-from"
          type="date"
          className="w-44"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
      </Field>
    </FormDialog>
  )
}

/** Owners: pay period, maximum shift and whether managers see pay. */
function TimeClockSettings({ settings }: { settings: Tenant }) {
  const [form, setForm] = useState({
    payPeriod: settings.payPeriod,
    payPeriodAnchor: settings.payPeriodAnchor,
    maxShiftHours: settings.maxShiftHours,
    managersSeePay: settings.managersSeePay,
  })
  const save = useAction((_: void, { api, tenant }) => api.patch(tenant.path(''), form), {
    success: 'Settings saved',
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Time clock settings</CardTitle>
        <CardDescription>
          Tala tracks and approves hours; payroll, deductions and overtime rules happen in your
          payroll tool, from the timecards export.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <Field className="w-44">
            <FieldLabel>Pay period</FieldLabel>
            <Select
              value={form.payPeriod}
              onValueChange={(v) => setForm({ ...form, payPeriod: v as Tenant['payPeriod'] })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="WEEKLY">Weekly</SelectItem>
                <SelectItem value="BIWEEKLY">Every two weeks</SelectItem>
                <SelectItem value="SEMI_MONTHLY">Twice a month</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {form.payPeriod !== 'SEMI_MONTHLY' && (
            <Field className="w-44">
              <FieldLabel htmlFor="tc-anchor">A period starts on</FieldLabel>
              <Input
                id="tc-anchor"
                type="date"
                value={form.payPeriodAnchor}
                onChange={(e) => setForm({ ...form, payPeriodAnchor: e.target.value })}
              />
            </Field>
          )}
          <Field className="w-36">
            <FieldLabel htmlFor="tc-max">Longest shift (hours)</FieldLabel>
            <Input
              id="tc-max"
              type="number"
              min={1}
              max={48}
              value={form.maxShiftHours}
              onChange={(e) => setForm({ ...form, maxShiftHours: Number(e.target.value) })}
            />
          </Field>
          <Field orientation="horizontal" className="w-auto">
            <Switch
              id="tc-pay"
              checked={form.managersSeePay}
              onCheckedChange={(managersSeePay) => setForm({ ...form, managersSeePay })}
            />
            <FieldLabel htmlFor="tc-pay">Managers see pay</FieldLabel>
          </Field>
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
        </form>
        <FieldDescription className="mt-2">
          Shifts longer than the longest shift are flagged for review, not cut.
        </FieldDescription>
      </CardContent>
    </Card>
  )
}

export function Staff() {
  const tenant = useTenant()
  const [showArchived, setShowArchived] = useState(false)
  const staff = useResource<{ data: StaffProfile[] }>('/staff', {
    includeArchived: showArchived,
  })
  const members = useAll<Membership>('/memberships')
  const settings = useResource<Tenant>('')
  const storeName = new Map(tenant.stores.map((s) => [s.id, s.name]))
  const memberById = new Map((members.data ?? []).map((m) => [m.id, m]))
  const taken = new Set(
    (staff.data?.data ?? []).flatMap((p) => (p.membershipId ? [p.membershipId] : [])),
  )
  const seesPay =
    tenant.role === 'OWNER' || (tenant.can('MANAGER') && settings.data?.managersSeePay === true)
  const pinLength = settings.data?.pinLength ?? 4
  const needsPin = (staff.data?.data ?? []).filter((p) => !p.archivedAt && !p.hasPin).length

  return (
    <>
      <PageHeader
        title="Staff"
        description="People who work shifts: they clock in and ring up sales with their PIN."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived
            </label>
            <ProfileDialog
              members={members.data ?? []}
              taken={taken}
              trigger={
                <Button>
                  <Plus /> Add person
                </Button>
              }
            />
          </>
        }
      />
      <PageBody>
        {needsPin > 0 && (
          <p className="text-sm text-muted-foreground">
            {needsPin === 1 ? '1 person has' : `${needsPin} people have`} no PIN yet and can't clock
            in until one is set.
          </p>
        )}
        {staff.isPending ? (
          <Loading />
        ) : staff.error ? (
          <ErrorState error={staff.error} retry={() => staff.refetch()} />
        ) : staff.data.data.length === 0 ? (
          <EmptyState
            icon={<IdCard />}
            title="No staff yet"
            description="Add the people who work shifts, then set a PIN for each."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Works at</TableHead>
                <TableHead>Signs in as</TableHead>
                <TableHead>PIN</TableHead>
                {seesPay && <TableHead>Per hour</TableHead>}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {staff.data.data.map((p) => {
                const member = p.membershipId ? memberById.get(p.membershipId) : undefined
                return (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">
                      {p.displayName} <ArchivedBadge archivedAt={p.archivedAt} />
                    </TableCell>
                    <TableCell>
                      {p.storeIds.map((id) => storeName.get(id) ?? '…').join(', ')}
                    </TableCell>
                    <TableCell className="text-sm">
                      {member ? (
                        memberName(member)
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {p.hasPin ? (
                        <Badge variant="secondary">Set</Badge>
                      ) : (
                        <Badge variant="outline">Not set</Badge>
                      )}
                    </TableCell>
                    {seesPay && (
                      <TableCell className="tabular-nums">
                        {p.payRate ? money(p.payRate.rateMinor, p.payRate.currency) : '—'}
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {!p.archivedAt && <PinDialog profile={p} length={pinLength} />}
                        {!p.archivedAt && seesPay && (
                          <PayRateDialog profile={p} currency={tenant.currency} />
                        )}
                        {!p.archivedAt && (
                          <ProfileDialog
                            profile={p}
                            members={members.data ?? []}
                            taken={taken}
                            trigger={
                              <Button size="sm" variant="ghost">
                                <Pencil /> Edit
                              </Button>
                            }
                          />
                        )}
                        <ArchiveButton
                          path={`/staff/${p.id}`}
                          archivedAt={p.archivedAt}
                          noun={p.displayName}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
        {tenant.role === 'OWNER' && settings.data && (
          <TimeClockSettings key={settings.data.updatedAt} settings={settings.data} />
        )}
      </PageBody>
    </>
  )
}
