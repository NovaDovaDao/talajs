import {
  createTranslator,
  registeredShopLocales,
  SHOP_LOCALE_EVENT,
  type Translator,
} from '@talajs/contracts/i18n'
import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '@/lib/api'

/**
 * The languages to try, in order (docs/design/shop-i18n.md): the order's own, then `?lang=`, then
 * the browser's. English comes last whatever happens.
 */
export function pageLanguages(
  orderLocale: string | null | undefined,
  search: string = location.search,
  browser: readonly string[] = navigator.languages ?? [],
): (string | null | undefined)[] {
  return [orderLocale, new URLSearchParams(search).get('lang'), ...browser]
}

/**
 * The page's translator, over the packs `serveCheckout({ locales })` loaded. A pack that
 * registers later re-renders the page.
 */
export function usePageTranslator(orderLocale: string | null | undefined): Translator {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    globalThis.addEventListener(SHOP_LOCALE_EVENT, bump)
    return () => globalThis.removeEventListener(SHOP_LOCALE_EVENT, bump)
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the re-read trigger
  const tr = useMemo(
    () =>
      createTranslator(pageLanguages(orderLocale), {
        packs: registeredShopLocales(),
        ...(import.meta.env.DEV
          ? {
              onMissing: (l: string, k: string) =>
                console.warn(`Tala checkout: no "${k}" in the ${l} pack, using English.`),
            }
          : {}),
      }),
    [orderLocale, version],
  )
  useEffect(() => {
    document.documentElement.lang = tr.locale
  }, [tr.locale])
  return tr
}

/** A failed request, in the page's language when the API sent a message code. */
export function errorText(tr: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    return tr.code(error.messageCode, error.messageValues) ?? error.message
  }
  return (error as Error | null)?.message ?? tr.t('error.generic')
}
