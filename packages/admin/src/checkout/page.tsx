import type { ChannelTheme, ErrorBody } from '@talajs/contracts'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { type ReactNode, useEffect } from 'react'
import { ApiError } from '@/lib/api'
import { channelThemeVars } from '../shop/theme'

/** The order's channel colors, on the whole page (theme.css maps them, under the site's own). */
export function useChannelTheme(theme: ChannelTheme | null | undefined) {
  const key = JSON.stringify(theme ?? null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the theme's value
  useEffect(() => {
    const vars = channelThemeVars(theme)
    const root = document.documentElement
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value)
    return () => {
      for (const name of Object.keys(vars)) root.style.removeProperty(name)
    }
  }, [key])
}

/** One card in the middle of the screen: the whole checkout page. */
export function CheckoutPage({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <main className="tala-checkout flex min-h-svh items-center justify-center bg-muted/40 p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="font-heading text-xl">{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  )
}

export interface CheckoutApi {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
}

/** The public checkout API: no sign-in, no cookies. */
export function checkoutApi(apiBase: string): CheckoutApi {
  const base = new URL(apiBase.replace(/\/?$/, '/'), document.baseURI)
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(new URL(path.replace(/^\//, ''), base), {
      method,
      credentials: 'omit',
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    })
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (!res.ok) {
      const error = (json as ErrorBody | null)?.error
      throw new ApiError(
        res.status,
        error?.code ?? 'internal_error',
        error?.message ?? res.statusText,
        error?.details,
        error?.messageCode,
        error?.messageValues,
      )
    }
    return json as T
  }
  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
  }
}
