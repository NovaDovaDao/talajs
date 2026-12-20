import type {
  PlaceOnlineOrder,
  ShopCheckout,
  ShopCustomer,
  ShopMenu,
  ShopOrder,
  ShopPastOrders,
  ShopSession,
  UpdateShopCustomer,
} from '@talajs/contracts'

export class ShopError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
    /** A catalog key the widget translates (docs/design/shop-i18n.md), and its values. */
    readonly messageCode?: string,
    readonly messageValues?: Record<string, unknown>,
  ) {
    super(message)
  }
}

/**
 * The public shop API (`/v1/shop`), with the channel's key and, when signed in, the customer's
 * token. No cookies. `locale` is the customer's language, sent with orders and sign-ins so their
 * emails are written in it.
 */
export function shopApi(
  apiBase: string,
  key: string,
  customerToken: () => string | null,
  locale: () => string | null = () => null,
) {
  const base = apiBase.replace(/\/+$/, '')
  const withLocale = () => {
    const l = locale()
    return l ? { locale: l } : {}
  }
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${base}/v1/shop${path}`, {
        method,
        credentials: 'omit',
        headers: {
          'x-tala-key': key,
          ...(customerToken() ? { 'x-tala-customer': customerToken() ?? '' } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch {
      throw new ShopError(
        "We couldn't reach the shop. Check your connection and try again.",
        'network',
        0,
      )
    }
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (!res.ok) {
      const error = json?.error as
        | {
            code?: string
            message?: string
            details?: unknown
            messageCode?: string
            messageValues?: Record<string, unknown>
          }
        | undefined
      throw new ShopError(
        error?.message ?? 'Something went wrong. Try again.',
        error?.code ?? 'internal_error',
        res.status,
        error?.details,
        error?.messageCode,
        error?.messageValues,
      )
    }
    return json as T
  }
  return {
    menu: (store: string) => request<ShopMenu>('GET', `/stores/${encodeURIComponent(store)}/menu`),
    place: (
      input: Omit<PlaceOnlineOrder, 'marketingOptIn' | 'pickupAt'> & {
        pickupAt: string | null
        marketingOptIn: boolean
      },
    ) => request<ShopOrder>('POST', '/orders', { ...input, ...withLocale() }),
    order: (token: string) => request<ShopOrder>('GET', `/orders/${encodeURIComponent(token)}`),
    pay: (token: string, provider: string, tipMinor: number) =>
      request<ShopCheckout>('POST', `/orders/${encodeURIComponent(token)}/pay`, {
        provider,
        tipMinor,
      }),
    code: (token: string, code: string) =>
      request<ShopOrder>('POST', `/orders/${encodeURIComponent(token)}/code`, { code }),
    points: (token: string, amountMinor: number) =>
      request<ShopOrder>('POST', `/orders/${encodeURIComponent(token)}/points`, { amountMinor }),
    removeDiscount: (token: string, discountId: string) =>
      request<ShopOrder>(
        'DELETE',
        `/orders/${encodeURIComponent(token)}/discounts/${encodeURIComponent(discountId)}`,
      ),
    signIn: (email: string) => request<null>('POST', '/sign-in', { email, ...withLocale() }),
    verify: (email: string, code: string) =>
      request<ShopSession>('POST', '/sign-in/verify', { email, code }),
    me: () => request<ShopCustomer>('GET', '/me'),
    updateMe: (input: UpdateShopCustomer) => request<ShopCustomer>('PATCH', '/me', input),
    myOrders: () => request<ShopPastOrders>('GET', '/me/orders?limit=20'),
    signOut: () => request<null>('POST', '/me/sign-out'),
  }
}
export type ShopApi = ReturnType<typeof shopApi>
