import { createTranslator, type Translator } from '@talajs/contracts/i18n'
import { createContext } from 'preact'
import { useContext } from 'preact/hooks'
import { ShopError } from './api'

/** The active translator; the element provides it (docs/design/shop-i18n.md). */
export const I18n = createContext<Translator>(createTranslator('en'))
export const useT = () => useContext(I18n)

/**
 * What to tell the customer about a failed request, in their language: the API's message code
 * when it sent one, our own text for a network failure, else the API's English message.
 */
export function errorText(tr: Translator, error: unknown): string {
  if (error instanceof ShopError) {
    if (error.code === 'network') return tr.t('error.network')
    return tr.code(error.messageCode, error.messageValues) ?? error.message
  }
  return error instanceof Error ? error.message : tr.t('error.generic')
}
