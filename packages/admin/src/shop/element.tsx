import {
  canonicalLocale,
  createTranslator,
  registeredShopLocales,
  registerShopLocale,
  SHOP_LOCALE_EVENT,
  type ShopLocalePack,
} from '@talajs/contracts/i18n'
import { render } from 'preact'
import { Shop } from './shop'
import styles from './styles.css?inline'

/**
 * `<tala-shop key="pk_…" store="main-street" api="https://cafe.example/tala">`: a floating bag
 * that opens the channel's menu, takes the order and its payment, and follows it to pickup
 * (docs/design/online-ordering.md §7), with the channel's branding, codes, points, tips and
 * customer sign-in (online-ordering-2.md). Everything lives in a shadow root.
 *
 * `prices="plain"` shows menu prices without the currency ("15", "3.50"), like a printed menu;
 * totals and payments keep it. Theming: custom properties and `::part()`s (admin README).
 *
 * Its language (shop-i18n.md) is the `lang` attribute, else the page's `<html lang>`, matched to
 * the closest registered pack, else English. Changing either re-renders in place: the bag stays.
 */
export class TalaShopElement extends HTMLElement {
  static observedAttributes = ['key', 'store', 'api', 'lang', 'prices']
  #root: ShadowRoot | null = null
  #html: MutationObserver | null = null
  #onPack = () => this.#render()

  /**
   * Adds a language: `customElements.get('tala-shop').register(pack)`. Same as
   * `registerShopLocale`; packs registered before this script loaded are picked up too.
   */
  static register(pack: ShopLocalePack) {
    registerShopLocale(pack)
  }

  connectedCallback() {
    this.#root ??= this.attachShadow({ mode: 'open' })
    globalThis.addEventListener(SHOP_LOCALE_EVENT, this.#onPack)
    this.#html = new MutationObserver(() => {
      if (!this.hasAttribute('lang')) this.#render()
    })
    this.#html.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    this.#render()
  }

  attributeChangedCallback() {
    if (this.#root) this.#render()
  }

  disconnectedCallback() {
    globalThis.removeEventListener(SHOP_LOCALE_EVENT, this.#onPack)
    this.#html?.disconnect()
    this.#html = null
    if (this.#root) render(null, this.#root)
  }

  #render() {
    const root = this.#root
    if (!root) return
    const key = this.getAttribute('key') ?? ''
    const store = this.getAttribute('store') ?? ''
    const api = this.getAttribute('api') ?? ''
    if (!key || !store || !api) {
      console.error(
        'tala-shop: set the key, store and api attributes (see the admin’s channel page).',
      )
      return
    }
    if (!root.querySelector('style')) {
      const style = document.createElement('style')
      style.textContent = styles
      root.append(style)
    }
    let mount = root.querySelector<HTMLDivElement>('div[data-mount]')
    if (!mount) {
      mount = document.createElement('div')
      mount.dataset.mount = ''
      root.append(mount)
    }
    const locale = canonicalLocale(this.getAttribute('lang') || document.documentElement.lang)
    const tr = createTranslator(locale, {
      packs: registeredShopLocales(),
      ...(import.meta.env.DEV
        ? {
            onMissing: (l: string, k: string) =>
              console.warn(`tala-shop: no "${k}" in the ${l} pack, using English.`),
          }
        : {}),
    })
    render(
      <Shop
        key={`${key}:${store}`}
        apiBase={api}
        channelKey={key}
        store={store}
        storageKey={`tala-shop:${key}:${store}`}
        tr={tr}
        locale={locale}
        prices={this.getAttribute('prices') === 'plain' ? 'plain' : 'symbol'}
      />,
      mount,
    )
  }
}

if (!customElements.get('tala-shop')) customElements.define('tala-shop', TalaShopElement)
