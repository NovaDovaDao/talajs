import { render } from 'preact'
import { Shop } from './shop'
import styles from './styles.css?inline'

/**
 * `<tala-shop key="pk_…" store="main-street" api="https://cafe.example/tala">`: a floating bag
 * that opens the channel's menu, takes the order and its payment, and follows it to pickup
 * (docs/design/online-ordering.md §7), with the channel's branding, codes, points, tips and
 * customer sign-in (online-ordering-2.md). Everything lives in a shadow root.
 */
export class TalaShopElement extends HTMLElement {
  static observedAttributes = ['key', 'store', 'api']
  #root: ShadowRoot | null = null

  connectedCallback() {
    this.#root ??= this.attachShadow({ mode: 'open' })
    this.#render()
  }

  attributeChangedCallback() {
    if (this.#root) this.#render()
  }

  disconnectedCallback() {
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
    render(
      <Shop
        key={`${key}:${store}`}
        apiBase={api}
        channelKey={key}
        store={store}
        storageKey={`tala-shop:${key}:${store}`}
      />,
      mount,
    )
  }
}

if (!customElements.get('tala-shop')) customElements.define('tala-shop', TalaShopElement)
