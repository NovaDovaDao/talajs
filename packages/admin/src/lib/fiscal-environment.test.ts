import { describe, expect, it } from 'vitest'
import {
  canChange,
  exportsText,
  replacedButValid,
  savedText,
  showsTest,
  switchText,
  whyNot,
} from './fiscal-environment'

const test = { production: false }
const production = { production: true }

describe('the change to production', () => {
  it('D1 the dialog says how many test documents wait when production is chosen', () => {
    expect(switchText({ ...test, waitingTestDocuments: 3 }, true)).toBe(
      '3 test documents still wait. Switching to production closes them. They stay in the history and are never sent.',
    )
    expect(switchText({ ...test, waitingTestDocuments: 1 }, true)).toBe(
      '1 test document still waits. Switching to production closes it. It stays in the history and is never sent.',
    )
  })

  it('D1 says nothing when nothing would be closed', () => {
    expect(switchText({ ...test, waitingTestDocuments: 3 }, false)).toBeNull()
    expect(switchText({ ...test, waitingTestDocuments: 3 }, undefined)).toBeNull()
    expect(switchText({ ...test, waitingTestDocuments: 0 }, true)).toBeNull()
    expect(switchText({ ...production, waitingTestDocuments: 0 }, true)).toBeNull()
  })

  it('D2 says what the change closed, by the number in the answer', () => {
    expect(savedText(test, { ...production, closedTestDocuments: 3 })).toBe(
      'Switched to production. 3 test documents closed.',
    )
    expect(savedText(test, { ...production, closedTestDocuments: 1 })).toBe(
      'Switched to production. 1 test document closed.',
    )
    expect(savedText(test, { ...production, closedTestDocuments: 0 })).toBe(
      'Switched to production.',
    )
    expect(savedText(production, { ...production, closedTestDocuments: 2 })).toBe(
      'Saved. 2 test documents closed.',
    )
    expect(savedText(production, test)).toBe('Saved.')
  })
})

describe('a document of the other environment', () => {
  it('C3 has no actions, and says why', () => {
    expect(canChange(production, production)).toBe(true)
    expect(canChange(test, test)).toBe(true)
    expect(canChange(production, test)).toBe(false)
    expect(canChange(test, production)).toBe(false)
    expect(canChange(null, test)).toBe(false)
    expect(whyNot(production, test)).toMatch(/^This is a test document/)
    expect(whyNot(test, production)).toMatch(/Switch tax documents back to production/)
    expect(whyNot(test, test)).toBeNull()
    expect(whyNot(null, test)).toBeNull()
  })

  it('is labelled only when it is a test document and the account is in production', () => {
    expect(showsTest(production, test)).toBe(true)
    expect(showsTest(production, production)).toBe(false)
    expect(showsTest(test, test)).toBe(false)
    expect(showsTest(null, test)).toBe(false)
  })
})

it('F8 the history offers to invalidate a replaced document that is still valid', () => {
  const doc = (id: string, relatedId: string | null, more = {}) => ({
    id,
    orderId: 'order' as string | null,
    relatedId,
    status: 'ACCEPTED' as const,
    ...more,
  })
  const original = doc('1', null)
  const replacement = doc('2', '1')
  const note = doc('3', '2')
  const all = [original, replacement, note]
  expect(all.filter((d) => replacedButValid(d, replacement, all))).toEqual([original])
  // Invalidated, or its invalidation waits to be sent by hand: nothing to do here.
  const voided = { ...original, status: 'VOIDED' as const }
  expect(replacedButValid(voided, replacement, [voided, replacement])).toBe(false)
  const event = doc('4', '1', { orderId: null, status: 'MANUAL' as const })
  expect(replacedButValid(original, replacement, [...all, event])).toBe(false)
  const refused = { ...event, status: 'REJECTED' as const }
  expect(replacedButValid(original, replacement, [...all, refused])).toBe(true)
  // The order's own document has its actions on the card, also when a note relates to it.
  expect(replacedButValid(original, original, [original, doc('5', '1')])).toBe(false)
})

it('B1 the exports card says which environment the files contain', () => {
  expect(exportsText(production)).toBe('These files contain only production documents.')
  expect(exportsText(test)).toBe('These files contain only test documents.')
})
