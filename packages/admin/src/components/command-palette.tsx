import type { Customer, Item, OrderHeader } from '@talajs/contracts'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@talajs/ui/components/command'
import { useTheme } from '@talajs/ui/theme-provider'
import { useQuery } from '@tanstack/react-query'
import {
  Keyboard,
  LayoutGrid,
  Monitor,
  Moon,
  Plus,
  ReceiptText,
  Store,
  Sun,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { type ReactNode, useDeferredValue, useState } from 'react'
import { useNavigate } from 'react-router'
import { money } from '@/lib/format'
import { type NavGroup, navMatches } from '@/lib/nav'
import type { Page } from '@/lib/queries'
import { useTenantKey } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

interface Action {
  id: string
  label: string
  icon: ReactNode
  keywords?: string
  run: () => void
}

/** Up to five of a list that match the search, or nothing until two characters are typed. */
function useFound<T>(path: string, q: string) {
  const { api } = useApp()
  const tenant = useTenant()
  const key = useTenantKey()
  return useQuery({
    queryKey: key(path, 'palette', q),
    queryFn: () => api.get<Page<T>>(tenant.path(path), { q, limit: 5 }),
    enabled: q.length >= 2,
    staleTime: 30_000,
  })
}

/**
 * ⌘K: every page and common action, and items, customers and orders that match what's typed.
 * Filtering is ours (not cmdk's), so server results aren't filtered twice.
 */
export function CommandPalette({
  open,
  onOpenChange,
  nav,
  onHelp,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  nav: NavGroup[]
  onHelp: () => void
}) {
  const tenant = useTenant()
  const navigate = useNavigate()
  const { setTheme } = useTheme()
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query.trim())
  const items = useFound<Item>('/items', q)
  const customers = useFound<Customer>('/customers', q)
  const orders = useFound<OrderHeader>('/orders', q)

  const close = () => {
    onOpenChange(false)
    setQuery('')
  }
  const theme = (t: 'light' | 'dark' | 'system') => () => {
    setTheme(t)
    close()
  }
  const go = (to: string) => {
    close()
    navigate(`/t/${tenant.tenantId}/${to}`)
  }

  const pages = nav.flatMap((g) => g.items).filter((i) => navMatches(i, q))
  const actions: Action[] = [
    ...(tenant.can('MANAGER')
      ? [
          {
            id: 'new-item',
            label: 'New item',
            icon: <Plus />,
            keywords: 'add product drink',
            run: () => go('items/new'),
          },
        ]
      : []),
    ...(tenant.stores.length > 1
      ? tenant.stores
          .filter((s) => s.id !== tenant.storeId)
          .map((s) => ({
            id: `store-${s.id}`,
            label: `Switch to ${s.name}`,
            icon: <Store />,
            keywords: 'store location change',
            run: () => {
              tenant.setStoreId(s.id)
              close()
            },
          }))
      : []),
    {
      id: 'account',
      label: 'Your account',
      icon: <UserRound />,
      keywords: 'password profile',
      run: () => go('account'),
    },
    { id: 'light', label: 'Light theme', icon: <Sun />, run: theme('light') },
    { id: 'dark', label: 'Dark theme', icon: <Moon />, run: theme('dark') },
    {
      id: 'system',
      label: 'Theme like the device',
      icon: <Monitor />,
      keywords: 'system auto',
      run: theme('system'),
    },
    {
      id: 'help',
      label: 'Keyboard shortcuts',
      icon: <Keyboard />,
      keywords: 'keys help',
      run: () => {
        close()
        onHelp()
      },
    },
  ].filter((a) => `${a.label} ${a.keywords ?? ''}`.toLowerCase().includes(q.toLowerCase()))

  const searching = q.length >= 2
  const loading = searching && (items.isFetching || customers.isFetching || orders.isFetching)
  const foundItems = searching ? (items.data?.data ?? []) : []
  const foundCustomers = searching ? (customers.data?.data ?? []) : []
  const foundOrders = searching ? (orders.data?.data ?? []) : []
  const nothing =
    pages.length +
      actions.length +
      foundItems.length +
      foundCustomers.length +
      foundOrders.length ===
    0

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      title="Search"
      description="Go to a page, run an action, or find an item, customer or order."
    >
      <Command shouldFilter={false}>
        <CommandInput
          placeholder="Search pages, items, customers, orders…"
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          {nothing && <CommandEmpty>{loading ? 'Searching…' : 'Nothing found.'}</CommandEmpty>}
          {foundOrders.length > 0 && (
            <CommandGroup heading="Orders">
              {foundOrders.map((o) => (
                <CommandItem
                  key={o.id}
                  value={`order-${o.id}`}
                  onSelect={() => go(`orders/${o.id}`)}
                >
                  <ReceiptText />
                  <span>
                    #{o.number}
                    {o.tabName && <span className="text-muted-foreground"> · {o.tabName}</span>}
                  </span>
                  <CommandShortcut>{money(o.totalMinor, o.currency)}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {foundItems.length > 0 && (
            <CommandGroup heading="Items">
              {foundItems.map((i) => (
                <CommandItem key={i.id} value={`item-${i.id}`} onSelect={() => go(`items/${i.id}`)}>
                  <LayoutGrid />
                  {i.name}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {foundCustomers.length > 0 && (
            <CommandGroup heading="Customers">
              {foundCustomers.map((c) => (
                <CommandItem
                  key={c.id}
                  value={`customer-${c.id}`}
                  onSelect={() => go(`customers/${c.id}`)}
                >
                  <UsersRound />
                  <span>
                    {c.name ?? c.email ?? c.phone ?? 'Customer'}
                    {c.name && (c.email || c.phone) && (
                      <span className="text-muted-foreground"> · {c.email ?? c.phone}</span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {pages.length > 0 && (
            <CommandGroup heading="Go to">
              {pages.map((p) => (
                <CommandItem key={p.to} value={`page-${p.to}`} onSelect={() => go(p.to)}>
                  <p.icon />
                  {p.label}
                  {p.key && <CommandShortcut>G {p.key.toUpperCase()}</CommandShortcut>}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {actions.length > 0 && (
            <CommandGroup heading="Actions">
              {actions.map((a) => (
                <CommandItem key={a.id} value={`action-${a.id}`} onSelect={a.run}>
                  {a.icon}
                  {a.label}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
