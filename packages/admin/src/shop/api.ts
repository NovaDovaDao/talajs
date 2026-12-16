import type { PlaceOnlineOrder, ShopCheckout, ShopMenu, ShopOrder } from '@talajs/contracts'

export class ShopError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

/** The public shop API (`/v1/shop`), with the channel's key. No cookies. */
export function shopApi(apiBase: string, key: string) {
  const base = apiBase.replace(/\/+$/, '')
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${base}/v1/shop${path}`, {
        method,
        credentials: 'omit',
        headers: {
          'x-tala-key': key,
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
        | { code?: string; message?: string; details?: unknown }
        | undefined
      throw new ShopError(
        error?.message ?? 'Something went wrong. Try again.',
        error?.code ?? 'internal_error',
        res.status,
        error?.details,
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
    ) => request<ShopOrder>('POST', '/orders', input),
    order: (token: string) => request<ShopOrder>('GET', `/orders/${encodeURIComponent(token)}`),
    pay: (token: string, provider: string) =>
      request<ShopCheckout>('POST', `/orders/${encodeURIComponent(token)}/pay`, { provider }),
  }
}
export type ShopApi = ReturnType<typeof shopApi>
