import type { MemberRole } from '@talajs/contracts'
import {
  Award,
  Boxes,
  ChefHat,
  ClipboardList,
  Clock,
  Coffee,
  FileCheck2,
  Gauge,
  Gift,
  History,
  IdCard,
  LayoutGrid,
  ListTree,
  Monitor,
  Percent,
  ReceiptText,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Store,
  TriangleAlert,
  Users,
  UsersRound,
  Vault,
  Wallet,
} from 'lucide-react'
import type { TenantSession } from './session'

export interface NavItem {
  to: string
  label: string
  icon: typeof Gauge
  role: MemberRole
  /** `g` then this key goes here. */
  key?: string
  /** Other words people search for it by, in the sidebar filter and the command palette. */
  keywords?: string
  /** Only for members with access to every store. */
  allStores?: boolean
  /** Only for people with a staff profile linked to their sign-in. */
  linked?: boolean
  /** Only where the deployment issues tax documents. */
  fiscal?: boolean
  /** Only where the current store has the kitchen screen turned on. */
  kitchen?: boolean
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

export const NAV: NavGroup[] = [
  {
    label: 'Sell',
    items: [
      {
        to: '',
        label: 'Overview',
        icon: Gauge,
        role: 'STAFF',
        key: 'h',
        keywords: 'dashboard home today',
      },
      {
        to: 'register',
        label: 'Register',
        icon: Coffee,
        role: 'STAFF',
        key: 'r',
        keywords: 'pos sell checkout',
      },
      {
        to: 'kitchen',
        label: 'Kitchen',
        icon: ChefHat,
        role: 'STAFF',
        key: 'k',
        kitchen: true,
        keywords: 'kds bar tickets prep display made',
      },
      {
        to: 'orders',
        label: 'Orders & tabs',
        icon: ReceiptText,
        role: 'STAFF',
        key: 'o',
        keywords: 'sales tabs receipts refunds',
      },
      {
        to: 'customers',
        label: 'Customers',
        icon: UsersRound,
        role: 'STAFF',
        key: 'c',
        keywords: 'guests regulars',
      },
      {
        to: 'loyalty',
        label: 'Loyalty',
        icon: Award,
        role: 'MANAGER',
        keywords: 'points rewards regulars referrals',
      },
      {
        to: 'channels',
        label: 'Online channels',
        icon: ShoppingBag,
        role: 'MANAGER',
        keywords: 'online ordering website shop storefront pickup embed',
      },
      {
        to: 'promotions',
        label: 'Promotions',
        icon: Gift,
        role: 'STAFF',
        key: 'p',
        keywords: 'discounts promo codes offers',
      },
      {
        to: 'my-hours',
        label: 'My hours',
        icon: Clock,
        role: 'STAFF',
        linked: true,
        keywords: 'clock in shifts',
      },
    ],
  },
  {
    label: 'Menu',
    items: [
      {
        to: 'items',
        label: 'Items',
        icon: LayoutGrid,
        role: 'STAFF',
        key: 'i',
        keywords: 'products drinks food prices sold out',
      },
      {
        to: 'categories',
        label: 'Categories',
        icon: ListTree,
        role: 'STAFF',
        keywords: 'sections',
      },
      {
        to: 'modifier-groups',
        label: 'Modifiers',
        icon: SlidersHorizontal,
        role: 'STAFF',
        key: 'm',
        keywords: 'options milk sizes extras',
      },
      { to: 'tax-rates', label: 'Tax rates', icon: Percent, role: 'STAFF', keywords: 'vat iva' },
    ],
  },
  {
    label: 'Operate',
    items: [
      {
        to: 'close-out',
        label: 'Close out',
        icon: Vault,
        role: 'MANAGER',
        key: 'e',
        keywords: 'end of day eod z report cash drawer count till reconcile',
      },
      {
        to: 'inventory',
        label: 'Inventory',
        icon: Boxes,
        role: 'STAFF',
        key: 'v',
        keywords: 'stock counts',
      },
      {
        to: 'stores',
        label: 'Stores',
        icon: Store,
        role: 'STAFF',
        key: 's',
        keywords: 'locations availability',
      },
      {
        to: 'terminals',
        label: 'Registers',
        icon: Monitor,
        role: 'MANAGER',
        keywords: 'terminals devices pair',
      },
      {
        to: 'review',
        label: 'Review queue',
        icon: TriangleAlert,
        role: 'MANAGER',
        allStores: true,
        key: 'q',
        keywords: 'conflicts problems',
      },
    ],
  },
  {
    label: 'People',
    items: [
      {
        to: 'members',
        label: 'Team',
        icon: Users,
        role: 'MANAGER',
        keywords: 'members invite sign-in roles',
      },
      {
        to: 'staff',
        label: 'Staff',
        icon: IdCard,
        role: 'MANAGER',
        keywords: 'pins pay rates employees',
      },
      {
        to: 'timecards',
        label: 'Timecards',
        icon: ClipboardList,
        role: 'MANAGER',
        key: 't',
        keywords: 'hours shifts payroll',
      },
    ],
  },
  {
    label: 'Business',
    items: [
      {
        to: 'payments',
        label: 'Payments',
        icon: Wallet,
        role: 'MANAGER',
        keywords: 'usdc card cash payment types',
      },
      {
        to: 'tax-documents',
        label: 'Tax documents',
        icon: FileCheck2,
        role: 'MANAGER',
        fiscal: true,
        keywords: 'invoices dte fiscal',
      },
      {
        to: 'activity',
        label: 'Activity',
        icon: History,
        role: 'MANAGER',
        key: 'a',
        keywords: 'audit log history',
      },
      {
        to: 'proposals',
        label: 'Assistant changes',
        icon: Sparkles,
        role: 'STAFF',
        keywords: 'mcp claude ai proposals',
      },
    ],
  },
]

/** The groups and items this person can see here. */
export function visibleNav(tenant: TenantSession, hasFiscal: boolean): NavGroup[] {
  return NAV.map((group) => ({
    ...group,
    items: group.items.filter(
      (i) =>
        tenant.can(i.role) &&
        (!i.allStores || tenant.storeIds.length === 0) &&
        (!i.linked || tenant.staffProfileId !== null) &&
        // Only where the deployment has a tax-document adapter (GET /fiscal isn't 404).
        (!i.fiscal || hasFiscal) &&
        (!i.kitchen || !!tenant.stores.find((s) => s.id === tenant.storeId)?.kitchenSince),
    ),
  })).filter((g) => g.items.length > 0)
}

/** Case- and accent-insensitive match on the label and keywords. */
export function navMatches(item: NavItem, query: string): boolean {
  const fold = (s: string) =>
    s
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
  const q = fold(query.trim())
  return q === '' || fold(`${item.label} ${item.keywords ?? ''}`).includes(q)
}
