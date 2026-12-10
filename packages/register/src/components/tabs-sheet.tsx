import type { OrderHeader } from '@talajs/contracts'
import { useQuery } from '@tanstack/react-query'
import { Receipt } from 'lucide-react'
import type { RegisterData } from '../data'
import { money } from '../money'
import { tabAge, tabAgeClass, useNow } from '../tab-age'
import { Panel } from './panel'

const since = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(iso))

/** Open tabs: pick one to add the cart to it, or to charge it. */
export function TabsSheet({
  data,
  onPick,
  onClose,
}: {
  data: RegisterData
  onPick: (tab: OrderHeader) => void
  onClose: () => void
}) {
  const now = useNow()
  const tabs = useQuery({
    queryKey: ['register', data.key, 'tabs'],
    queryFn: () => data.loadOpenTabs(),
  })
  return (
    <Panel onOpenChange={(open) => !open && onClose()} title="Open tabs">
      {tabs.isPending ? (
        <p className="py-6 text-center text-muted-foreground">Loading…</p>
      ) : tabs.error ? (
        <p className="py-6 text-center text-destructive">Couldn't load the tabs.</p>
      ) : tabs.data.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground">
          <Receipt className="size-8" />
          <p>No open tabs. Add items, then Open tab.</p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y">
          {tabs.data.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => onPick(t)}
                className="flex min-h-14 w-full items-center gap-3 px-1 text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {t.tabName ?? `Order ${t.number}`}
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    Since {since(t.openedAt)} ·{' '}
                    <span className={tabAgeClass[tabAge(t.openedAt, now).level]}>
                      {tabAge(t.openedAt, now).label}
                    </span>
                  </span>
                </span>
                <span className="text-right tabular-nums">
                  <span className="block font-medium">{money(t.balanceDueMinor, t.currency)}</span>
                  {t.paidMinor > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      of {money(t.totalMinor, t.currency)}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
