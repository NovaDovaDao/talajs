import { describe, expect, it } from 'vitest'
import { DOCUMENT_TEXT, documentLanguage } from './document.js'

describe('texts of the tax document page', () => {
  it('has every text in every language', () => {
    for (const texts of Object.values(DOCUMENT_TEXT)) {
      expect(Object.keys(texts)).toEqual(Object.keys(DOCUMENT_TEXT.en))
      expect(Object.values(texts).every((text) => text.trim().length > 0)).toBe(true)
    }
  })

  it('finds the language of a tag', () => {
    expect(documentLanguage('es')).toBe('es')
    expect(documentLanguage(' ES-sv')).toBe('es')
    expect(documentLanguage('en-US')).toBe('en')
    for (const tag of ['fr', 'est', '', '*', null, undefined, 'constructor', '__proto__']) {
      expect(documentLanguage(tag)).toBe(null)
    }
  })
})
