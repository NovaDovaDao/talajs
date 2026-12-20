import { describe, expect, it } from 'vitest'
import checkoutCss from '../checkout/theme.css?raw'
import shopCss from './styles.css?raw'

/**
 * Theming (admin README): every color, radius, shadow and font comes from a custom property.
 * Defaults are written once, in the token block; nothing else may hard-code one.
 */

/** Each rule's selector and body, comments dropped (no nesting in these files beyond @media). */
function rules(css: string) {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{([\s\S]*?\})\s*\}/g, '$1')
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = '', body = '']) => ({
    selector: selector.trim(),
    body,
  }))
}

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(|\b(?:white|black)\b/i

function hardCoded(css: string, tokenBlocks: string[]) {
  const found: string[] = []
  for (const { selector, body } of rules(css)) {
    if (
      tokenBlocks.includes(selector) ||
      selector.startsWith('@keyframes') ||
      /^\d|^from|^to/.test(selector)
    )
      continue
    for (const declaration of body.split(';')) {
      const [prop = '', ...rest] = declaration.split(':')
      const name = prop.trim()
      const value = rest.join(':').trim()
      if (!name || name.startsWith('--')) continue
      const where = `${selector} { ${name}: ${value} }`
      if (COLOR.test(value)) found.push(where)
      if (/radius/.test(name) && /\d+px/.test(value)) found.push(where)
      if (/shadow/.test(name) && !/^(var\(--[\w-]+(, ?none)?\)|none)$/.test(value))
        found.push(where)
      if (name === 'font-family' && !value.startsWith('var(')) found.push(where)
      if (/^border(-(top|right|bottom|left))?$/.test(name) && /\d+px/.test(value)) found.push(where)
    }
  }
  return found
}

describe('the stylesheets', () => {
  it("hard-code no colors, radii, shadows or fonts outside the widget's token block", () => {
    expect(hardCoded(shopCss, [':host', '.tala-shop'])).toEqual([])
  })

  it("map the checkout pages' look from the same tokens", () => {
    expect(hardCoded(checkoutCss, [':root', '.tala-checkout'])).toEqual([])
  })

  it('catch a hard-coded value', () => {
    expect(hardCoded('.x { color: #fff; border-radius: 10px }', [])).toHaveLength(2)
  })
})
