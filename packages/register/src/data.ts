import type {
  Category,
  Customer,
  FiscalField,
  FloorView,
  Item,
  LoyaltyProgram,
  ModifierGroup,
  Order,
  OrderHeader,
  PaymentType,
  Store,
  StoreItem,
  TaxProfile,
  TaxRate,
} from '@talajs/contracts'
import type { ReactNode } from 'react'
import type { DisplayQr } from './display'

/** Everything the register needs to sell in one store. */
export interface Catalog {
  store: Store
  items: Item[]
  modifierGroups: ModifierGroup[]
  categories: Category[]
  /** Include archived rates: items may still point at them. */
  taxRates: TaxRate[]
  /** Per-store availability and price overrides. */
  storeItems: StoreItem[]
  /**
   * The business's ways of taking money outside Tala (its card terminal, a transfer), offered
   * after Cash. Archived ones are left out.
   */
  paymentTypes: PaymentType[]
}

/** A cart line as the register sends it. Ids are made on the device, so retries never double. */
export interface LineInput {
  id: string
  variantId: string
  quantity: number
  modifierIds: string[]
  note?: string
}

/** A payment taken at the counter: cash, or one of the business's payment types. */
export interface Tender {
  id: string
  method: 'CASH' | PaymentType['method']
  amountMinor: number
  tipMinor: number
  /** Taken as this payment type (the card terminal, a transfer). Absent for cash. */
  paymentTypeId?: string
  /** For a payment type: the approval code, last digits, transfer number. */
  reference?: string
}

/**
 * Where the register reads and writes. The admin implements it over the REST API (online); the
 * POS app over a local database and the sync outbox (offline-first). The screens don't know
 * which one they talk to.
 */
export interface RegisterData {
  /** Changes when the source changes (another store or business); part of every cache key. */
  key: string
  loadCatalog(): Promise<Catalog>
  /** Item (or variant) ids, most sold first, for the favourites row. Optional. */
  loadFavourites?(): Promise<string[]>
  /** Open tabs in this store, newest first. */
  loadOpenTabs(): Promise<OrderHeader[]>
  loadOrder(id: string): Promise<Order>
  /** Open an order (a sale, or a tab with `tabName`, at `tableId`) with its first lines. */
  openOrder(input: {
    id: string
    lines: LineInput[]
    tabName?: string
    tableId?: string
  }): Promise<Order>
  addLines(order: Order, lines: LineInput[]): Promise<Order>
  pay(order: Order, tender: Tender): Promise<Order>
  /** Close a fully paid order; `taxProfileId` makes it a business invoice. */
  complete(order: Order, options?: { taxProfileId?: string }): Promise<Order>
  /** Present when the business issues tax documents: business invoices at checkout. */
  invoices?: BusinessInvoices
  /** Present when the register can discount orders (online: the limit is checked there). */
  discounts?: RegisterDiscounts
  /** Present when the register can put customers on orders and spend their points (online). */
  customers?: RegisterCustomers
  /**
   * Present when staff can mark items sold out from the register (online). A long press on an
   * item offers it; sold-out items stay on screen, greyed out, to put back on sale.
   */
  availability?: { set(itemId: string, available: boolean): Promise<void> }
  /** Present when the store takes online orders (online): the Online button and its list. */
  online?: RegisterOnline
  /**
   * Present when the register works with tables (online; docs/design/tables.md): Tabs opens the
   * floor, and a tab can be moved, split onto another check, merged or handed off.
   */
  floor?: RegisterFloor
}

/** Where moved lines go: another open tab, or a new one. */
export type MoveTo = { orderId: string } | { newTab: { tabName: string; tableId: string | null } }

export interface RegisterFloor {
  /** Sections, tables and open tabs in this store. The register polls it while it's open. */
  load(): Promise<FloorView>
  /** Who is on the register now, for "Mine" and handing off; null when no one is. */
  staffProfileId: string | null
  /** Move the tab to another table, or to none (the bar). */
  moveTab(order: Order, tableId: string | null): Promise<Order>
  moveLines(order: Order, lineIds: string[], to: MoveTo): Promise<{ from: Order; to: Order }>
  /** Put every line on `intoOrderId` and close this tab; returns that tab. */
  merge(order: Order, intoOrderId: string): Promise<Order>
  handOff(orderIds: string[], staffProfileId: string | null): Promise<void>
}

/**
 * Online orders at the counter (docs/design/online-ordering.md): paid ones show up to be made,
 * marked ready, handed over, or canceled and refunded. The register polls `list`.
 */
export interface RegisterOnline {
  /** Paid online orders in this store not yet picked up (`fulfillment` PAID or READY). */
  list(): Promise<Order[]>
  ready(order: Order): Promise<Order>
  /** Hands it over: completes the order. */
  pickedUp(order: Order): Promise<Order>
  /** Refunds what was paid and emails the customer `reason`. */
  cancel(order: Order, reason: string): Promise<Order>
}

/** A manual discount as the register sends it. */
export interface DiscountInput {
  id: string
  /** A line; omit for the whole order. */
  lineId?: string
  kind: 'AMOUNT' | 'PERCENT'
  /** Minor units, or basis points (1000 = 10%). */
  value: number
  reason: string
  /** A manager's PIN, when the discount is over the staff limit. */
  approvalPin?: string
}

/**
 * Manual discounts. Over the staff limit, `add` rejects with an error whose `code` is
 * `approval_required`; the register then asks for a manager's PIN and tries again.
 */
export interface RegisterDiscounts {
  /** Offered as one-tap reasons; any other can be typed. */
  reasons: string[]
  add(order: Order, input: DiscountInput): Promise<Order>
  /** Takes a manual discount off, or a promo code (all of its discounts). */
  remove(order: Order, discountId: string): Promise<Order>
  /**
   * Apply a promo code (online). Rejects with an `Error` whose message says why it doesn't
   * apply. Absent: no code button.
   */
  applyCode?(order: Order, code: string): Promise<Order>
}

/** A new customer, as the register adds them. At least one of the three. */
export interface NewCustomer {
  name: string | null
  phone: string | null
  email: string | null
}

/**
 * Customers at the register: look one up or add one, put them on the order, and spend their
 * loyalty points (docs/design/loyalty.md). Points are earned by the API when the order completes.
 */
export interface RegisterCustomers {
  /** By name, phone or email. */
  search(q: string): Promise<Customer[]>
  create(input: NewCustomer): Promise<Customer>
  /** Put a customer on the order, or take them off (`null`). */
  attach(order: Order, customerId: string | null): Promise<Order>
  /** Present when points can be spent: the business's program (off or on) and the redemption. */
  loyalty?: {
    program(): Promise<LoyaltyProgram>
    /** An amount off the order, paid with the customer's points. Taken off like a discount. */
    redeem(order: Order, input: { id: string; amountMinor: number }): Promise<Order>
  }
}

/** Buyers' tax details for business invoices (the business's tax-document adapter's fields). */
export interface BusinessInvoices {
  /** The fields to ask for, from the adapter (keys: `taxId`, `legalName`, `address.line`, …). */
  form: FiscalField[]
  /** By tax id or name. */
  search(q: string): Promise<TaxProfile[]>
  create(input: Record<string, unknown>): Promise<TaxProfile>
}

/** Another way to pay that the host app provides (e.g. a QR code checkout). Online only. */
export interface ExtraTender {
  id: string
  label: string
  icon?: ReactNode
  /**
   * Rendered instead of the tender sheet; call `onPaid` with the updated order. Call
   * `showOnDisplay` with the checkout's QR code to put it on the customer display.
   */
  render(props: {
    order: Order
    onPaid: (order: Order) => void
    onClose: () => void
    showOnDisplay: (qr: DisplayQr | null) => void
  }): ReactNode
}
