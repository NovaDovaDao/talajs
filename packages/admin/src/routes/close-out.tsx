import type { CloseOut as CloseOutReport, Membership, StaffProfile } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Field, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { Table, TableBody, TableCell, TableRow } from '@talajs/ui/components/table'
import { ChevronLeft, ChevronRight, Printer, Vault } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Link } from 'react-router'
import { MoneyInput } from '@/components/money-input'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { businessToday, shiftDay } from '@/lib/business-day'
import { money, when } from '@/lib/format'
import { useAction, useAll, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const longDay = (day: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`))

/** Names for actor strings: members by subject, register staff by `staff:<id>`. */
function useActorNames() {
  const members = useAll<Membership>('/memberships', { includeArchived: true })
  const staff = useAll<StaffProfile>('/staff', { includeArchived: true })
  const names = new Map<string, string>()
  for (const m of members.data ?? []) names.set(m.subject, m.displayName ?? m.email ?? m.subject)
  for (const s of staff.data ?? []) names.set(`staff:${s.id}`, s.displayName)
  return (actor: string) =>
    names.get(actor) ?? (actor.startsWith('terminal:') ? 'A register' : actor)
}

function Rows({ rows }: { rows: [ReactNode, ReactNode, string?][] }) {
  return (
    <Table>
      <TableBody>
        {rows.map(([label, value, className], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows
          <TableRow key={i} className={className}>
            <TableCell>{label}</TableCell>
            <TableCell className="text-right tabular-nums">{value}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function CountCash({ report }: { report: CloseOutReport }) {
  const [counted, setCounted] = useState<number | null>(report.closed?.countedCashMinor ?? null)
  const [note, setNote] = useState('')
  const close = useAction(
    (_: void, { api, tenant }) =>
      api.post<CloseOutReport>(tenant.path('/reports/close-out'), {
        storeId: report.storeId,
        date: report.date,
        countedCashMinor: counted ?? 0,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    { success: 'Day closed' },
  )
  const difference = counted === null ? null : counted - report.cash.expectedMinor
  const m = (n: number) => money(n, report.currency)
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        close.mutate()
      }}
    >
      <Field>
        <FieldLabel htmlFor="counted">Cash counted (without the starting float)</FieldLabel>
        <MoneyInput
          id="counted"
          value={counted}
          onChange={setCounted}
          currency={report.currency}
          allowEmpty
        />
      </Field>
      {difference !== null && (
        <p
          className={
            difference === 0
              ? 'text-sm text-muted-foreground'
              : difference < 0
                ? 'text-sm font-medium text-destructive'
                : 'text-sm font-medium text-amber-600 dark:text-amber-400'
          }
        >
          {difference === 0
            ? 'The drawer balances.'
            : difference < 0
              ? `${m(-difference)} short.`
              : `${m(difference)} over.`}
        </p>
      )}
      <Field>
        <FieldLabel htmlFor="note">Note (optional)</FieldLabel>
        <Input
          id="note"
          value={note}
          maxLength={500}
          placeholder="Why it's over or short, who counted"
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <Button type="submit" disabled={counted === null || close.isPending} className="w-fit">
        {report.closed ? 'Close again with this count' : 'Close the day'}
      </Button>
    </form>
  )
}

function Report({ report }: { report: CloseOutReport }) {
  const name = useActorNames()
  const m = (n: number) => money(n, report.currency)
  const { sales, cash, voids } = report
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {report.openTabs.count > 0 && (
        <Card className="border-amber-500/50 lg:col-span-2">
          <CardHeader>
            <CardTitle>
              {report.openTabs.count === 1
                ? '1 tab is still open'
                : `${report.openTabs.count} tabs are still open`}
            </CardTitle>
            <CardDescription>
              {m(report.openTabs.balanceMinor)} not paid yet. Settle or void them before you count
              the cash, or they carry over to the next day.
            </CardDescription>
            <CardAction>
              <Button asChild variant="outline" size="sm">
                <Link to="../orders?view=tabs">Open tabs</Link>
              </Button>
            </CardAction>
          </CardHeader>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Sales</CardTitle>
          <CardDescription>
            {sales.orders === 1 ? '1 order' : `${sales.orders} orders`} completed
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Rows
            rows={[
              ['Gross sales', m(sales.grossMinor + sales.discountMinor)],
              ['Discounts', sales.discountMinor ? `−${m(sales.discountMinor)}` : m(0)],
              ['Tax', m(sales.taxMinor)],
              ['Total', m(sales.totalMinor), 'font-medium'],
              ['Tips', m(sales.tipMinor)],
              ['Refunds', sales.refundedMinor ? `−${m(sales.refundedMinor)}` : m(0)],
            ]}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Payments</CardTitle>
          <CardDescription>Tips included, by how people paid</CardDescription>
        </CardHeader>
        <CardContent>
          {report.payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payments.</p>
          ) : (
            <Rows
              rows={report.payments.map((p) => [
                <span key={p.key}>
                  {p.label} <span className="text-muted-foreground">× {p.count}</span>
                </span>,
                <span key={p.key}>
                  {m(p.amountMinor + p.tipMinor)}
                  {p.tipMinor > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {m(p.tipMinor)} tips
                    </span>
                  )}
                </span>,
              ])}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Cash drawer</CardTitle>
          <CardDescription>What the day should have added to the drawer</CardDescription>
          {report.closed && (
            <CardAction>
              <Badge variant="secondary">Closed</Badge>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Rows
            rows={[
              ['Cash taken, with tips', m(cash.takenMinor)],
              ['Cash refunds', cash.refundedMinor ? `−${m(cash.refundedMinor)}` : m(0)],
              ['Expected', m(cash.expectedMinor), 'font-medium'],
              ...(report.closed
                ? ([
                    ['Counted', m(report.closed.countedCashMinor)],
                    [
                      'Difference',
                      report.closed.differenceMinor === 0
                        ? 'Balanced'
                        : report.closed.differenceMinor < 0
                          ? `${m(-report.closed.differenceMinor)} short`
                          : `${m(report.closed.differenceMinor)} over`,
                      report.closed.differenceMinor < 0 ? 'text-destructive' : undefined,
                    ],
                  ] as [ReactNode, ReactNode, string?][])
                : []),
            ]}
          />
          {report.closed && (
            <p className="text-sm text-muted-foreground">
              Closed by {name(report.closed.by)}, {when(report.closed.at)}
              {report.closed.note ? `: ${report.closed.note}` : '.'}
            </p>
          )}
          <CountCash key={report.closed?.at ?? 'open'} report={report} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Discounts and voids</CardTitle>
          <CardDescription>Who gave what away</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {report.discounts.length === 0 && voids.orders === 0 && voids.lines === 0 ? (
            <p className="text-sm text-muted-foreground">None.</p>
          ) : (
            <>
              {report.discounts.length > 0 && (
                <Rows
                  rows={report.discounts.map((d) => [
                    <span key={d.label}>
                      {d.label}{' '}
                      <span className="text-muted-foreground">
                        × {d.count}
                        {d.source === 'MANUAL' ? ' (manual)' : ''}
                      </span>
                    </span>,
                    m(d.amountMinor),
                  ])}
                />
              )}
              {report.discountsByStaff.length > 0 && (
                <div>
                  <h3 className="mb-1 text-sm font-medium">Manual discounts by person</h3>
                  <Rows
                    rows={report.discountsByStaff.map((d) => [
                      `${name(d.actor)} × ${d.count}`,
                      m(d.amountMinor),
                    ])}
                  />
                </div>
              )}
              {(voids.orders > 0 || voids.lines > 0) && (
                <div>
                  <h3 className="mb-1 text-sm font-medium">Voids</h3>
                  <Rows
                    rows={[
                      [`Orders voided × ${voids.orders}`, m(voids.ordersMinor)],
                      [`Lines voided × ${voids.lines}`, m(voids.linesMinor)],
                      ...voids.byStaff.map(
                        (v) =>
                          [
                            <span key={v.actor} className="pl-4 text-muted-foreground">
                              {name(v.actor)} × {v.count}
                            </span>,
                            m(v.amountMinor),
                          ] as [ReactNode, ReactNode],
                      ),
                    ]}
                  />
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/** End of day: sales, payments, the cash drawer, and who discounted or voided what. */
export function CloseOut() {
  const tenant = useTenant()
  const store = tenant.stores.find((s) => s.id === tenant.storeId)
  const today = store ? businessToday(store.timezone, store.dayCutoffMinutes) : ''
  const [picked, setPicked] = useState<string | null>(null)
  const date = picked ?? today
  const report = useResource<CloseOutReport>(
    store ? '/reports/close-out' : null,
    store ? { storeId: store.id, date } : undefined,
  )
  return (
    <>
      <PageHeader
        title="Close out"
        description="End the day: check the sales, count the cash, and see who discounted or voided what."
        actions={
          store && (
            <>
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous day"
                onClick={() => setPicked(shiftDay(date, -1))}
              >
                <ChevronLeft />
              </Button>
              <Input
                type="date"
                className="w-40"
                value={date}
                max={today}
                aria-label="Business day"
                onChange={(e) => e.target.value && setPicked(e.target.value)}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="Next day"
                disabled={date >= today}
                onClick={() => setPicked(shiftDay(date, 1))}
              >
                <ChevronRight />
              </Button>
              <Button variant="outline" onClick={() => window.print()}>
                <Printer /> Print
              </Button>
            </>
          )
        }
      />
      <PageBody>
        {!store ? (
          <EmptyState icon={<Vault />} title="No store yet" description="Create a store first." />
        ) : report.isPending ? (
          <Loading />
        ) : report.error ? (
          <ErrorState error={report.error} retry={() => report.refetch()} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {store.name}, {longDay(report.data.date)}
              {report.data.over ? '' : ' (still going)'}
            </p>
            <Report report={report.data} />
          </>
        )}
      </PageBody>
    </>
  )
}
