import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@talajs/ui/components/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
} from '@talajs/ui/components/sidebar'
import { useTheme } from '@talajs/ui/theme-provider'
import { useQuery } from '@tanstack/react-query'
import {
  Building2,
  Check,
  ChevronRight,
  ChevronsUpDown,
  ClipboardList,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  UserRound,
} from 'lucide-react'
import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useCounterMode } from '@/lib/counter-mode'
import { type NavGroup, navMatches, visibleNav } from '@/lib/nav'
import type { Page } from '@/lib/queries'
import { useTenantKey } from '@/lib/queries'
import { useFiscalAccount } from '@/lib/register-data'
import { useApp, useTenant } from '@/lib/session'
import { MOD, useShortcuts } from '@/lib/shortcuts'
import { CommandPalette } from './command-palette'
import { Kbd } from './kbd'
import { ShortcutsDialog } from './shortcuts-dialog'

function StoreSwitcher() {
  const { stores, storeId, setStoreId } = useTenant()
  if (stores.length === 0) return null
  return (
    <Select value={storeId ?? undefined} onValueChange={setStoreId}>
      <SelectTrigger className="w-full" aria-label="Store">
        <SelectValue placeholder="Choose a store" />
      </SelectTrigger>
      <SelectContent>
        {stores.map((s) => (
          <SelectItem key={s.id} value={s.id}>
            {s.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function UserMenu({ onHelp }: { onHelp: () => void }) {
  const { auth } = useApp()
  const { displayName, role, tenantName, tenantId, memberships } = useTenant()
  const { setTheme } = useTheme()
  const navigate = useNavigate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg">
          <ShieldCheck />
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium">{displayName}</span>
            <span className="truncate text-xs text-muted-foreground">{role.toLowerCase()}</span>
          </div>
          <ChevronsUpDown className="ml-auto" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuItem onSelect={() => navigate(`/t/${tenantId}/account`)}>
          <UserRound /> Your account
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onHelp}>
          <Keyboard /> Keyboard shortcuts
          <span className="ml-auto">
            <Kbd>?</Kbd>
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Businesses</DropdownMenuLabel>
        {memberships.length > 1 ? (
          memberships.map((m) => (
            <DropdownMenuItem key={m.tenantId} onSelect={() => navigate(`/t/${m.tenantId}`)}>
              {m.tenantId === tenantId ? <Check /> : <Building2 />}
              <span className="truncate">{m.tenantName}</span>
            </DropdownMenuItem>
          ))
        ) : (
          <DropdownMenuItem disabled>
            <Check /> <span className="truncate">{tenantName}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => navigate('/')}>
          <ClipboardList /> All businesses
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setTheme('light')}>
          <Sun /> Light
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setTheme('dark')}>
          <Moon /> Dark
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setTheme('system')}>
          <Monitor /> System
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            await auth.signOut()
            navigate('/sign-in')
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** How many of a list there are, up to 99 ("99+"), refreshed every minute. */
function useCount(path: string, query: Record<string, string | undefined>, enabled: boolean) {
  const { api } = useApp()
  const tenant = useTenant()
  const key = useTenantKey()
  const count = useQuery({
    queryKey: key(path, 'count', query),
    queryFn: () => api.get<Page<unknown>>(tenant.path(path), { ...query, limit: 99 }),
    enabled,
    refetchInterval: 60_000,
  })
  const n = count.data?.data.length ?? 0
  if (n === 0) return null
  return count.data?.nextCursor ? '99+' : String(n)
}

const COLLAPSED_KEY = 'tala-admin:nav-collapsed'

/** Sidebar sections people closed, kept on this device. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
      return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const toggle = (label: string) => {
    const next = collapsed.includes(label)
      ? collapsed.filter((l) => l !== label)
      : [...collapsed, label]
    setCollapsed(next)
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
  }
  return [collapsed, toggle] as const
}

function SidebarNav({ nav }: { nav: NavGroup[] }) {
  const tenant = useTenant()
  const [filter, setFilter] = useState('')
  const [collapsed, toggle] = useCollapsed()
  const filtering = filter.trim() !== ''
  const hasReview = nav.some((g) => g.items.some((i) => i.to === 'review'))
  const badges: Record<string, string | null> = {
    orders: useCount(
      '/orders',
      { status: 'OPEN', isTab: 'true', storeId: tenant.storeId ?? undefined },
      true,
    ),
    review: useCount('/review-items', { status: 'OPEN' }, hasReview),
  }
  const groups = nav
    .map((g) => ({ ...g, items: g.items.filter((i) => navMatches(i, filter)) }))
    .filter((g) => g.items.length > 0)

  return (
    <>
      <div className="px-2 group-data-[collapsible=icon]:hidden">
        <SidebarInput
          aria-label="Filter the menu"
          placeholder="Filter the menu"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setFilter('')
          }}
        />
      </div>
      {groups.length === 0 && (
        <p className="px-4 py-2 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
          No page called "{filter.trim()}".
        </p>
      )}
      {groups.map((group) => {
        // A filter opens every section; so does the icon-only sidebar, which has no headings.
        const closed = !filtering && collapsed.includes(group.label)
        return (
          <SidebarGroup key={group.label} className="py-1">
            <SidebarGroupLabel asChild>
              <button
                type="button"
                aria-expanded={!closed}
                className="flex w-full items-center gap-1 hover:text-sidebar-foreground"
                onClick={() => toggle(group.label)}
              >
                {group.label}
                <ChevronRight
                  className={`ml-auto size-3.5 transition-transform ${closed ? '' : 'rotate-90'}`}
                />
              </button>
            </SidebarGroupLabel>
            <SidebarGroupContent
              className={closed ? 'hidden group-data-[collapsible=icon]:block' : undefined}
            >
              <SidebarMenu>
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <NavLink to={item.to} end={item.to === ''}>
                      {({ isActive }) => (
                        <SidebarMenuButton isActive={isActive} tooltip={item.label}>
                          <item.icon />
                          <span>{item.label}</span>
                          {badges[item.to] && (
                            <span
                              className="ml-auto rounded-full bg-sidebar-accent px-1.5 text-xs font-medium tabular-nums"
                              title={
                                item.to === 'orders'
                                  ? `${badges[item.to]} open tabs`
                                  : `${badges[item.to]} to review`
                              }
                            >
                              {badges[item.to]}
                            </span>
                          )}
                        </SidebarMenuButton>
                      )}
                    </NavLink>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )
      })}
    </>
  )
}

export function AppShell() {
  const tenant = useTenant()
  const fiscal = useFiscalAccount()
  const location = useLocation()
  const navigate = useNavigate()
  const onRegister = /\/register\/?$/.test(location.pathname)
  const [counter] = useCounterMode()
  // The register opens with the sidebar collapsed, to give the items and the cart the room.
  const [open, setOpen] = useState(true)
  const [registerOpen, setRegisterOpen] = useState(false)
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const nav = visibleNav(tenant, fiscal !== null)
  const locked = onRegister && counter

  useShortcuts({
    onPalette: () => !locked && setPalette((o) => !o),
    onHelp: () => !locked && setHelp(true),
    // Counter mode keeps the register on screen: no jumping away from it by keyboard.
    goTo: locked
      ? null
      : (key) => {
          const item = nav.flatMap((g) => g.items).find((i) => i.key === key)
          if (!item) return false
          navigate(`/t/${tenant.tenantId}/${item.to}`)
          return true
        },
  })

  if (locked) {
    return (
      <div className="h-svh bg-background">
        <Outlet />
      </div>
    )
  }
  return (
    <SidebarProvider
      open={onRegister ? registerOpen : open}
      onOpenChange={onRegister ? setRegisterOpen : setOpen}
    >
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <div className="flex items-center gap-2 px-1 py-1.5 group-data-[collapsible=icon]:hidden">
            <div className="flex size-8 items-center justify-center rounded-md bg-primary font-heading text-sm font-bold text-primary-foreground">
              T
            </div>
            <span className="truncate font-heading font-semibold">{tenant.tenantName}</span>
          </div>
          <div className="group-data-[collapsible=icon]:hidden">
            <StoreSwitcher />
          </div>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={`Search (${MOD} K)`} onClick={() => setPalette(true)}>
                <Search />
                <span>Search</span>
                <span className="ml-auto flex gap-0.5">
                  <Kbd>{MOD}</Kbd>
                  <Kbd>K</Kbd>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarNav nav={nav} />
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <UserMenu onHelp={() => setHelp(true)} />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      {/* min-w-0: a page never grows wider than the space beside the sidebar (the register's
          Popular row scrolls sideways inside it instead of widening the whole page). */}
      <SidebarInset className="min-w-0">
        <Outlet />
      </SidebarInset>
      <CommandPalette
        open={palette}
        onOpenChange={setPalette}
        nav={nav}
        onHelp={() => setHelp(true)}
      />
      <ShortcutsDialog open={help} onOpenChange={setHelp} nav={nav} />
    </SidebarProvider>
  )
}
