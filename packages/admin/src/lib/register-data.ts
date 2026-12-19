import type {
  Category,
  Customer,
  FiscalAccount,
  FloorTable,
  FloorView,
  Item,
  LoyaltyProgram,
  ModifierGroup,
  Order,
  OrderHeader,
  PaymentType,
  SalesReport,
  Store,
  StoreItem,
  TaxProfile,
  TaxRate,
  Tenant,
} from '@talajs/contracts'
import type { MoveTo, RegisterData } from '@talajs/register'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Api, Query } from './api'
import { type Page, useResource } from './queries'
import { useApp, useTenant } from './session'

/** Days of sales the favourites row looks at. */
const FAVOURITE_DAYS = 30

async function all<T>(api: Api, path: string, query: Query = {}) {
  const out: T[] = []
  let cursor: string | undefined
  do {
    const page = await api.get<Page<T>>(path, { limit: 200, ...query, cursor })
    out.push(...page.data)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return out
}

const localDate = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(date)

/**
 * The register over the REST API, for the selected store. Sales are attributed to whoever is
 * on the register (`staffProfileId`). Every write refreshes the admin's other screens.
 */
export function useOnlineRegisterData(
  store: Store | undefined,
  staffProfileId: string | null,
): RegisterData | null {
  const { api } = useApp()
  const tenant = useTenant()
  const client = useQueryClient()
  const fiscal = useFiscalAccount()
  const reasons = useResource<Tenant>('').data?.discountReasons
  // The floor is offered once the store has a table.
  const hasFloor =
    (useQuery({
      queryKey: ['t', tenant.tenantId, 'floor-tables', 'any', store?.id],
      queryFn: () =>
        api.get<Page<FloorTable>>(tenant.path('/floor-tables'), { storeId: store?.id, limit: 1 }),
      enabled: !!store,
      staleTime: 60_000,
    }).data?.data.length ?? 0) > 0
  return useMemo(() => {
    if (!store) return null
    const path = tenant.path
    const changed = async <T>(work: Promise<T>) => {
      const result = await work
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
      return result
    }
    return {
      key: `${tenant.tenantId}:${store.id}`,
      async loadCatalog() {
        const [current, items, modifierGroups, categories, taxRates, storeItems, paymentTypes] =
          await Promise.all([
            api.get<Store>(path(`/stores/${store.id}`)),
            all<Item>(api, path('/items')),
            all<ModifierGroup>(api, path('/modifier-groups')),
            all<Category>(api, path('/categories')),
            all<TaxRate>(api, path('/tax-rates'), { includeArchived: true }),
            api.get<{ data: StoreItem[] }>(path(`/stores/${store.id}/items`)),
            all<PaymentType>(api, path('/payment-types')),
          ])
        return {
          store: current,
          items,
          modifierGroups,
          categories,
          taxRates,
          storeItems: storeItems.data,
          paymentTypes,
        }
      },
      async loadFavourites() {
        const now = new Date()
        const report = await api.get<SalesReport>(path('/reports/sales'), {
          storeId: store.id,
          groupBy: 'item',
          from: localDate(new Date(now.getTime() - FAVOURITE_DAYS * 86_400_000), store.timezone),
          to: localDate(now, store.timezone),
        })
        // Rows are per variant (or item name for custom lines), most sold first.
        return [...report.rows]
          .sort((a, b) => Number(b.quantity ?? 0) - Number(a.quantity ?? 0))
          .map((r) => r.key)
      },
      async loadOpenTabs() {
        const page = await api.get<Page<OrderHeader>>(path('/orders'), {
          storeId: store.id,
          status: 'OPEN',
          isTab: true,
          limit: 100,
        })
        return page.data
      },
      loadOrder: (id) => api.get<Order>(path(`/orders/${id}`)),
      openOrder: ({ id, lines, tabName, tableId }) =>
        changed(
          api.post<Order>(path('/orders'), {
            id,
            storeId: store.id,
            source: 'ADMIN',
            isTab: !!tabName,
            tabName: tabName ?? null,
            tableId: tableId ?? null,
            lines,
            ...(staffProfileId ? { staffProfileId } : {}),
          }),
        ),
      addLines: (order, lines) =>
        changed(
          api.post<Order>(path(`/orders/${order.id}/lines`), {
            expectedVersion: order.version,
            lines,
          }),
        ),
      pay: (order, tender) =>
        changed(
          api.post<Order>(path(`/orders/${order.id}/payments`), {
            id: tender.id,
            method: tender.method,
            amountMinor: tender.amountMinor,
            tipMinor: tender.tipMinor,
            expectedVersion: order.version,
            // The business's payment types (its card terminal, a transfer) are recorded here.
            ...(tender.paymentTypeId
              ? {
                  paymentTypeId: tender.paymentTypeId,
                  ...(tender.reference ? { reference: tender.reference } : {}),
                }
              : {}),
          }),
        ),
      complete: (order, options) =>
        changed(
          api.post<Order>(path(`/orders/${order.id}/complete`), {
            expectedVersion: order.version,
            ...(options?.taxProfileId ? { taxProfileId: options.taxProfileId } : {}),
          }),
        ),
      availability: {
        set: async (itemId, available) => {
          await api.put(path(`/stores/${store.id}/items/${itemId}/availability`), { available })
        },
      },
      discounts: {
        reasons: reasons ?? [],
        add: (order, input) =>
          changed(
            api.post<Order>(path(`/orders/${order.id}/discounts`), {
              ...input,
              expectedVersion: order.version,
            }),
          ),
        remove: (order, discountId) =>
          changed(api.del<Order>(path(`/orders/${order.id}/discounts/${discountId}`))),
        applyCode: (order, code) =>
          changed(
            api.post<Order>(path(`/orders/${order.id}/codes`), {
              code,
              expectedVersion: order.version,
            }),
          ),
      },
      customers: {
        search: async (q) =>
          (await api.get<Page<Customer>>(path('/customers'), { q, limit: 20 })).data,
        create: (input) => api.post<Customer>(path('/customers'), input),
        attach: (order, customerId) =>
          changed(
            api.patch<Order>(path(`/orders/${order.id}`), {
              customerId,
              expectedVersion: order.version,
            }),
          ),
        loyalty: {
          program: () => api.get<LoyaltyProgram>(path('/loyalty')),
          redeem: (order, input) =>
            changed(
              api.post<Order>(path(`/orders/${order.id}/loyalty`), {
                ...input,
                expectedVersion: order.version,
              }),
            ),
        },
      },
      // Tables, once the store has one (docs/design/tables.md).
      ...(hasFloor
        ? {
            floor: {
              staffProfileId,
              load: () => api.get<FloorView>(path(`/stores/${store.id}/floor`)),
              moveTab: (order: Order, tableId: string | null) =>
                changed(
                  api.patch<Order>(path(`/orders/${order.id}`), {
                    tableId,
                    expectedVersion: order.version,
                  }),
                ),
              moveLines: (order: Order, lineIds: string[], to: MoveTo) =>
                changed(
                  api.post<{ from: Order; to: Order }>(path(`/orders/${order.id}/move-lines`), {
                    lineIds,
                    to,
                    expectedVersion: order.version,
                  }),
                ),
              merge: (order: Order, intoOrderId: string) =>
                changed(
                  api.post<Order>(path(`/orders/${order.id}/merge`), {
                    intoOrderId,
                    expectedVersion: order.version,
                  }),
                ),
              handOff: async (orderIds: string[], to: string | null) => {
                await changed(api.post(path('/orders/hand-off'), { orderIds, staffProfileId: to }))
              },
            },
          }
        : {}),
      // Online orders, once the store has been set up for them (paused stores still finish theirs).
      ...(store.onlineOrders || store.onlineHours.length > 0
        ? {
            online: {
              list: async () => {
                const page = await api.get<{ data: { id: string }[] }>(path('/orders'), {
                  storeId: store.id,
                  fulfillment: 'PAID,READY',
                  limit: 50,
                })
                return Promise.all(page.data.map((o) => api.get<Order>(path(`/orders/${o.id}`))))
              },
              ready: (order: Order) =>
                changed(
                  api.post<Order>(path(`/orders/${order.id}/ready`), {
                    expectedVersion: order.version,
                  }),
                ),
              pickedUp: (order: Order) =>
                changed(
                  api.post<Order>(path(`/orders/${order.id}/picked-up`), {
                    expectedVersion: order.version,
                  }),
                ),
              cancel: (order: Order, reason: string) =>
                changed(
                  api.post<Order>(path(`/orders/${order.id}/cancel-online`), {
                    expectedVersion: order.version,
                    reason,
                  }),
                ),
            },
          }
        : {}),
      // Business invoices, when the business issues tax documents.
      ...(fiscal?.status === 'ACTIVE' && fiscal.forms.taxProfile.length > 0
        ? {
            invoices: {
              form: fiscal.forms.taxProfile,
              search: async (q: string) =>
                (await api.get<Page<TaxProfile>>(path('/tax-profiles'), { q, limit: 20 })).data,
              create: (input: Record<string, unknown>) =>
                api.post<TaxProfile>(path('/tax-profiles'), input),
            },
          }
        : {}),
    } satisfies RegisterData
  }, [api, tenant, client, store, staffProfileId, fiscal, reasons, hasFloor])
}

/**
 * The business's tax-document account, or null when the deployment doesn't issue them (404).
 */
export function useFiscalAccount() {
  const { api } = useApp()
  const tenant = useTenant()
  return (
    useQuery({
      queryKey: ['t', tenant.tenantId, 'fiscal'],
      queryFn: () => api.get<FiscalAccount>(tenant.path('/fiscal')).catch(() => null),
      staleTime: 60_000,
    }).data ?? null
  )
}
