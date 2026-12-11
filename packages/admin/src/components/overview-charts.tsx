import type { Overview } from '@talajs/contracts'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@talajs/ui/components/chart'
import { cn } from '@talajs/ui/utils'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from 'recharts'
import { money } from '@/lib/format'
import {
  currentHourIndex,
  dayLabel,
  hourLabel,
  percentChange,
  segments,
  trimHours,
  WEEKDAYS,
} from '@/lib/overview'

/**
 * Color roles for the charts (validated: docs in the dataviz skill's palette). One accent hue for
 * the data that's the point, a gray for context, categorical slots in a fixed order for payment
 * types. Each mode has its own steps; text never takes a series color.
 */
const ROLES =
  '[--viz-accent:#257de0] dark:[--viz-accent:#338ced] [--viz-context:#8f8f8f] dark:[--viz-context:#6f6f6f] ' +
  '[--viz-1:#257de0] [--viz-2:#f47230] [--viz-3:#00b894] [--viz-4:#f2a600] [--viz-5:#ee7fac] [--viz-6:#008a17] ' +
  'dark:[--viz-1:#338ced] dark:[--viz-2:#e76624] dark:[--viz-3:#00a888] dark:[--viz-4:#d28e05] dark:[--viz-5:#e24d8b] dark:[--viz-6:#0aac23]'

/** A label inside a fill: white, except near-black on yellow (slot 4). */
const INK = ['text-white', 'text-white', 'text-white', 'text-[#0b0b0b]', 'text-white', 'text-white']

function compact(minor: number, currency: string) {
  const units = minor / 100
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    notation: units >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: 0,
  }).format(units)
}

function Kpi({
  label,
  value,
  change,
  versus,
}: {
  label: string
  value: string
  change: number | null
  versus: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="font-heading text-3xl">{value}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        {change === null ? (
          'Nothing to compare with yet'
        ) : change === 0 ? (
          `No change ${versus}`
        ) : (
          <span className="inline-flex items-center gap-1">
            {change >= 0 ? (
              <ArrowUpRight className="size-4 text-[#006c10] dark:text-[#53c556]" aria-hidden />
            ) : (
              <ArrowDownRight className="size-4 text-destructive" aria-hidden />
            )}
            <span
              className={cn(
                'font-medium',
                change >= 0 ? 'text-[#006c10] dark:text-[#53c556]' : 'text-destructive',
              )}
            >
              {change >= 0 ? '+' : '−'}
              {Math.abs(change)}%
            </span>{' '}
            {versus}
          </span>
        )}
      </CardContent>
    </Card>
  )
}

/** A small table under a chart: every value the chart shows, without hovering. */
function TableView({ rows }: { rows: [string, string][] }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
      <table className="mt-2 w-full">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k} className="border-b last:border-0">
              <td className="py-1 text-muted-foreground">{k}</td>
              <td className="py-1 text-right tabular-nums">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}

function Hours({ o, weekday }: { o: Overview; weekday: string }) {
  const nowIndex = currentHourIndex(o.hours, o.timezone)
  const data = trimHours(o.hours).map((h) => ({
    hour: hourLabel(h.hour),
    // Today stops at the current hour rather than dropping to zero.
    today: o.hours.indexOf(h) <= nowIndex ? h.salesMinor : null,
    typical: h.typicalMinor,
  }))
  const hasTypical = o.hours.some((h) => h.typicalMinor !== null)
  const config = {
    today: { label: 'Today', color: 'var(--viz-accent)' },
    typical: { label: `A typical ${weekday}`, color: 'var(--viz-context)' },
  } satisfies ChartConfig
  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>Today by hour</CardTitle>
        <CardDescription>
          {hasTypical
            ? `Sales each hour, against the average of the last ${weekday}s`
            : 'Sales each hour'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sales yet.</p>
        ) : (
          <ChartContainer config={config} className="aspect-auto h-56 w-full">
            <ComposedChart data={data} margin={{ left: 4, right: 12, top: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis
                width={56}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => compact(v, o.currency)}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    formatter={(value, name) => (
                      <span className="flex w-full justify-between gap-4">
                        <span className="text-muted-foreground">
                          {config[name as keyof typeof config]?.label}
                        </span>
                        <span className="font-medium tabular-nums">
                          {money(Number(value), o.currency)}
                        </span>
                      </span>
                    )}
                  />
                }
              />
              {hasTypical && (
                <Line
                  dataKey="typical"
                  type="monotone"
                  stroke="var(--color-typical)"
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              )}
              <Area
                dataKey="today"
                type="monotone"
                stroke="var(--color-today)"
                strokeWidth={2}
                fill="var(--color-today)"
                fillOpacity={0.1}
                dot={false}
                isAnimationActive={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--card)' }}
              />
              {hasTypical && <ChartLegend content={<ChartLegendContent />} />}
            </ComposedChart>
          </ChartContainer>
        )}
        <TableView
          rows={trimHours(o.hours).map((h) => [
            hourLabel(h.hour),
            `${money(h.salesMinor, o.currency)}${h.typicalMinor === null ? '' : ` (typical ${money(h.typicalMinor, o.currency)})`}`,
          ])}
        />
      </CardContent>
    </Card>
  )
}

function Days({ o }: { o: Overview }) {
  const data = o.days.map((d) => ({ day: dayLabel(d.date), sales: d.salesMinor, orders: d.orders }))
  const config = { sales: { label: 'Sales', color: 'var(--viz-accent)' } } satisfies ChartConfig
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last 14 days</CardTitle>
        <CardDescription>Sales each business day</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="day"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              interval="preserveStartEnd"
              minTickGap={12}
            />
            <YAxis
              width={56}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => compact(v, o.currency)}
            />
            <ChartTooltip
              cursor={{ fill: 'var(--muted)', opacity: 0.5 }}
              content={
                <ChartTooltipContent
                  hideIndicator
                  formatter={(value, _name, item) => (
                    <span className="flex w-full justify-between gap-4">
                      <span className="font-medium tabular-nums">
                        {money(Number(value), o.currency)}
                      </span>
                      <span className="text-muted-foreground">
                        {(item.payload as { orders: number }).orders} orders
                      </span>
                    </span>
                  )}
                />
              }
            />
            <Bar
              dataKey="sales"
              fill="var(--color-sales)"
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
              isAnimationActive={false}
            />
          </BarChart>
        </ChartContainer>
        <TableView
          rows={o.days.map((d) => [
            dayLabel(d.date),
            `${money(d.salesMinor, o.currency)} · ${d.orders} orders`,
          ])}
        />
      </CardContent>
    </Card>
  )
}

/** Weekday × hour, darker is busier: when to have more people on. */
function Busy({ o }: { o: Overview }) {
  if (o.busy.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Busy hours</CardTitle>
          <CardDescription>Shows up after a week of sales.</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  const hoursUsed = trimHours(
    o.hours.map((h) => ({
      ...h,
      salesMinor: o.busy.some((b) => b.hour === h.hour) ? 1 : 0,
      typicalMinor: null,
    })),
    0,
  ).map((h) => h.hour)
  const max = Math.max(...o.busy.map((b) => b.orders))
  const cell = (weekday: number, hour: number) =>
    o.busy.find((b) => b.weekday === weekday && b.hour === hour)?.orders ?? 0
  // Monday first, as a week reads on a rota.
  const days = [1, 2, 3, 4, 5, 6, 0]
  return (
    <Card>
      <CardHeader>
        <CardTitle>Busy hours</CardTitle>
        <CardDescription>Average orders, last four weeks</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          className="grid gap-[2px] text-xs"
          style={{ gridTemplateColumns: `2.5rem repeat(${hoursUsed.length}, minmax(0, 1fr))` }}
          role="img"
          aria-label="Average orders by weekday and hour"
        >
          <span />
          {hoursUsed.map((h, i) => (
            <span key={h} className="overflow-visible whitespace-nowrap text-muted-foreground">
              {i % 3 === 0 ? hourLabel(h) : ''}
            </span>
          ))}
          {days.map((d) => (
            <div key={d} className="contents">
              <span className="text-muted-foreground">{WEEKDAYS[d]}</span>
              {hoursUsed.map((h) => {
                const n = cell(d, h)
                return (
                  <span
                    key={h}
                    title={`${WEEKDAYS[d]} ${hourLabel(h)}: ${n} orders on average`}
                    className="h-5 rounded-[3px] bg-muted"
                    style={
                      n > 0
                        ? {
                            background: `color-mix(in oklab, var(--viz-accent) ${Math.round(15 + (85 * n) / max)}%, transparent)`,
                          }
                        : undefined
                    }
                  />
                )
              })}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          Fewer
          <span className="h-2 w-24 rounded-full bg-gradient-to-r from-[color-mix(in_oklab,var(--viz-accent)_15%,transparent)] to-[var(--viz-accent)]" />
          More (up to {max} an hour)
        </div>
      </CardContent>
    </Card>
  )
}

function TopItems({ o }: { o: Overview }) {
  const max = Math.max(1, ...o.topItems.map((i) => i.amountMinor))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Best sellers</CardTitle>
        <CardDescription>Last 7 days, by sales</CardDescription>
      </CardHeader>
      <CardContent>
        {o.topItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sales yet.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {o.topItems.map((i) => (
              <li
                key={i.name}
                className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3"
              >
                <span className="truncate" title={i.name}>
                  {i.name}
                </span>
                <span
                  className="h-3 rounded-r-[4px] bg-[var(--viz-accent)]"
                  style={{ width: `${Math.max(2, (100 * i.amountMinor) / max)}%` }}
                  title={`${i.quantity} sold`}
                />
                <span className="tabular-nums">{money(i.amountMinor, o.currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function Payments({ o }: { o: Overview }) {
  const parts = segments(o.payments)
  return (
    <Card>
      <CardHeader>
        <CardTitle>How people paid today</CardTitle>
        <CardDescription>Tips included</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {parts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <>
            <div
              className="flex h-7 gap-[2px]"
              role="img"
              aria-label={parts.map((p) => `${p.label} ${p.share}%`).join(', ')}
            >
              {parts.map((p) => (
                <div
                  key={p.key}
                  className={cn(
                    'flex items-center overflow-hidden rounded-[4px] px-2 text-xs font-medium',
                    INK[p.slot],
                  )}
                  style={{ width: `${p.share}%`, background: `var(--viz-${p.slot + 1})` }}
                  title={`${p.label}: ${money(p.amountMinor, o.currency)} (${p.share}%)`}
                >
                  {p.share >= 12 ? `${p.share}%` : ''}
                </div>
              ))}
            </div>
            <ul className="flex flex-col gap-1 text-sm">
              {parts.map((p) => (
                <li key={p.key} className="flex items-center gap-2">
                  <span
                    className="size-2.5 shrink-0 rounded-[2px]"
                    style={{ background: `var(--viz-${p.slot + 1})` }}
                    aria-hidden
                  />
                  <span className="flex-1">{p.label}</span>
                  <span className="tabular-nums">{money(p.amountMinor, o.currency)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** The managers' charts on the Overview page; `children` sit between the headline numbers and the charts. */
export function OverviewCharts({
  overview: o,
  children,
}: {
  overview: Overview
  children?: React.ReactNode
}) {
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(`${o.date}T12:00:00Z`),
  )
  const avg = (k: { salesMinor: number; orders: number }) =>
    k.orders === 0 ? 0 : Math.round(k.salesMinor / k.orders)
  // Last week's numbers stop at this time of day, so the comparison is like for like.
  const versus = `vs last ${weekday} so far`
  return (
    <div className={cn('flex flex-col gap-4', ROLES)}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Sales today"
          value={money(o.today.salesMinor, o.currency)}
          change={percentChange(o.today.salesMinor, o.lastWeek.salesMinor)}
          versus={versus}
        />
        <Kpi
          label="Orders"
          value={String(o.today.orders)}
          change={percentChange(o.today.orders, o.lastWeek.orders)}
          versus={versus}
        />
        <Kpi
          label="Average order"
          value={money(avg(o.today), o.currency)}
          change={
            o.today.orders && o.lastWeek.orders
              ? percentChange(avg(o.today), avg(o.lastWeek))
              : null
          }
          versus={versus}
        />
        <Kpi
          label="Tips today"
          value={money(o.today.tipMinor, o.currency)}
          change={percentChange(o.today.tipMinor, o.lastWeek.tipMinor)}
          versus={versus}
        />
      </div>
      {children}
      <div className="grid gap-4 lg:grid-cols-3">
        <Hours o={o} weekday={weekday} />
        <Payments o={o} />
        <Days o={o} />
        <Busy o={o} />
        <TopItems o={o} />
      </div>
    </div>
  )
}
