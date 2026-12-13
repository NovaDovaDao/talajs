import type { Customer, CustomerLoyalty, LoyaltyEntryKind, LoyaltyProgram } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@talajs/ui/components/card'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { FormDialog } from '@/components/form-dialog'
import { Loading } from '@/components/states'
import { when } from '@/lib/format'
import { useAction, useResource } from '@/lib/queries'
import { hasRole, useTenant } from '@/lib/session'
import { multiplierLabel } from '@/routes/loyalty'

const KIND: Record<LoyaltyEntryKind, string> = {
  EARN: 'Earned',
  WELCOME: 'Welcome bonus',
  REFERRAL: 'Referral',
  REDEEM: 'Spent',
  RETURN: 'Given back',
  CLAWBACK: 'Refund',
  ADJUST: 'Adjusted',
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n))
const nameOf = (c: Pick<Customer, 'name' | 'email' | 'phone'>) =>
  c.name ?? c.email ?? c.phone ?? 'Customer'

/** A manager adds or takes off points, with a note. */
function AdjustDialog({ customerId }: { customerId: string }) {
  const [points, setPoints] = useState('')
  const [note, setNote] = useState('')
  const n = /^-?\d+$/.test(points.trim()) ? Number(points) : 0
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path(`/customers/${customerId}/loyalty/adjustments`), {
        id: uuidv7(),
        points: n,
        note: note.trim(),
      }),
    { success: 'Points adjusted' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          Adjust
        </Button>
      }
      title="Adjust points"
      description="Add points (a number) or take them off (a minus sign first)."
      onOpen={() => {
        setPoints('')
        setNote('')
      }}
      disabled={n === 0 || !note.trim()}
      pending={save.isPending}
      onSubmit={async () => {
        await save.mutateAsync()
        return true
      }}
    >
      <Field>
        <FieldLabel htmlFor="adj-points">Points</FieldLabel>
        <Input
          id="adj-points"
          inputMode="numeric"
          value={points}
          placeholder="100 or -50"
          onChange={(e) => setPoints(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="adj-note">Why</FieldLabel>
        <Input
          id="adj-note"
          maxLength={200}
          value={note}
          placeholder="Sorry about the wait"
          onChange={(e) => setNote(e.target.value)}
        />
        <FieldDescription>Shown in their history.</FieldDescription>
      </Field>
    </FormDialog>
  )
}

/** Pick who referred this customer, or clear it. */
function ReferrerDialog({ customer }: { customer: Customer }) {
  const [q, setQ] = useState('')
  const search = q.trim()
  const found = useResource<{ data: Customer[] }>(search.length >= 2 ? '/customers' : null, {
    q: search,
    limit: 10,
  })
  const [open, setOpen] = useState(false)
  const set = useAction(
    (referredById: string | null, { api, tenant }) =>
      api.patch(tenant.path(`/customers/${customer.id}`), { referredById }),
    { success: 'Saved', onSuccess: () => setOpen(false) },
  )
  return (
    <FormDialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant="ghost">
          {customer.referredById ? 'Change' : 'Set'}
        </Button>
      }
      title="Referred by"
      description="The customer who brought them in. Both get referral points on their first order that earns points."
      submitLabel="Clear"
      disabled={!customer.referredById}
      pending={set.isPending}
      onOpen={() => setQ('')}
      onSubmit={async () => {
        await set.mutateAsync(null)
        return true
      }}
    >
      <div className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search customers"
          className="pl-9"
          placeholder="Name, phone or email"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        {found.data?.data
          .filter((c) => c.id !== customer.id)
          .map((c) => (
            <Button
              key={c.id}
              type="button"
              variant="outline"
              className="justify-start"
              disabled={set.isPending}
              onClick={() => set.mutate(c.id)}
            >
              {nameOf(c)}
              {c.name && (c.phone || c.email) && (
                <span className="text-muted-foreground">{c.phone ?? c.email}</span>
              )}
            </Button>
          ))}
        {search.length >= 2 && found.data?.data.length === 0 && (
          <p className="text-sm text-muted-foreground">No customer found.</p>
        )}
      </div>
    </FormDialog>
  )
}

/** The customer's points: balance, level, who referred them, and the latest changes. */
export function CustomerPoints({ customer }: { customer: Customer }) {
  const tenant = useTenant()
  const program = useResource<LoyaltyProgram>('/loyalty')
  const points = useResource<CustomerLoyalty>(`/customers/${customer.id}/loyalty`, { limit: 20 })
  const referrer = useResource<Customer>(
    customer.referredById ? `/customers/${customer.referredById}` : null,
  )
  const p = points.data
  return (
    <Card>
      <CardHeader>
        <CardTitle>Points</CardTitle>
        {hasRole(tenant.role, 'MANAGER') && (
          <CardAction>
            <AdjustDialog customerId={customer.id} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {!p ? (
          <Loading rows={2} />
        ) : (
          <>
            <div className="flex items-baseline gap-2">
              <span className="font-heading text-3xl font-semibold tabular-nums" data-balance>
                {p.balance}
              </span>
              <span className="text-muted-foreground">points</span>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">Earned in all</dt>
              <dd className="tabular-nums">{p.lifetimePoints}</dd>
              <dt className="text-muted-foreground">Orders</dt>
              <dd className="tabular-nums">
                {p.completedOrders}
                {p.multiplierBps > 10_000 && ` · earning ${multiplierLabel(p.multiplierBps)}`}
              </dd>
              <dt className="text-muted-foreground">Referred by</dt>
              <dd className="flex items-center justify-between gap-2">
                {referrer.data ? (
                  <Link className="underline" to={`../${referrer.data.id}`} relative="path">
                    {nameOf(referrer.data)}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">Nobody</span>
                )}
                <ReferrerDialog customer={customer} />
              </dd>
            </dl>
            {program.data && !program.data.active && (
              <p className="text-muted-foreground">
                Loyalty points are off: nobody earns or spends them.
              </p>
            )}
            {p.entries.length > 0 && (
              <ul className="flex flex-col divide-y border-t" data-entries>
                {p.entries.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2 py-2">
                    <span className="flex min-w-0 flex-col">
                      <span>
                        {KIND[e.kind]}
                        {e.orderNumber && (
                          <span className="text-muted-foreground"> · order {e.orderNumber}</span>
                        )}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {e.note ? `${e.note} · ` : ''}
                        {when(e.createdAt)}
                      </span>
                    </span>
                    <span
                      className={`tabular-nums ${e.points > 0 ? 'text-primary' : 'text-muted-foreground'}`}
                    >
                      {signed(e.points)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
