import type { FiscalAccount, FiscalDocument } from '@talajs/contracts'

/**
 * Test and production tax documents, as the admin talks about them. The API enforces the rule (a
 * document is sent and changed only in its own environment); this says it before someone tries.
 */

type Account = Pick<FiscalAccount, 'production'>
type Document = Pick<FiscalDocument, 'production'>

const closes = (n: number) => `${n} test ${n === 1 ? 'document' : 'documents'}`

/** In the account dialog: what choosing production does to the test documents that wait. */
export function switchText(
  account: Pick<FiscalAccount, 'production' | 'waitingTestDocuments'>,
  production: unknown,
): string | null {
  const n = account.waitingTestDocuments
  if (production !== true || account.production || n === 0) return null
  return n === 1
    ? '1 test document still waits. Switching to production closes it. It stays in the history and is never sent.'
    : `${closes(n)} still wait. Switching to production closes them. They stay in the history and are never sent.`
}

/** After the save. The number is the API's: sales can go on while the dialog is open. */
export function savedText(
  before: Account,
  after: Pick<FiscalAccount, 'production' | 'closedTestDocuments'>,
): string {
  const closed = after.closedTestDocuments ?? 0
  return [
    after.production && !before.production ? 'Switched to production.' : 'Saved.',
    ...(closed > 0 ? [`${closes(closed)} closed.`] : []),
  ].join(' ')
}

/** Can this document be sent or changed? Only in its own environment. Null: not known yet. */
export const canChange = (account: Account | null, doc: Document) =>
  account !== null && account.production === doc.production

/** Why it can't, as the API says it; null when it can. */
export function whyNot(account: Account | null, doc: Document): string | null {
  if (!account || canChange(account, doc)) return null
  return doc.production
    ? 'This is a production document. Switch tax documents back to production to send or change it.'
    : "This is a test document. It can't be sent or changed now that tax documents are in production."
}

type Listed = Pick<FiscalDocument, 'id' | 'orderId' | 'relatedId' | 'status'>

/**
 * A document that was replaced and is still valid: its invalidation didn't finish. The order's card
 * acts on the replacement, so the history offers to invalidate this one. Not while an invalidation
 * waits to be sent by hand. `all`: the order's documents and their events (events have no order).
 */
export const replacedButValid = (
  doc: Listed,
  current: Pick<FiscalDocument, 'id'> | null,
  all: Listed[],
) => {
  const about = all.filter((d) => d.relatedId === doc.id)
  return (
    doc.status === 'ACCEPTED' &&
    current !== null &&
    doc.id !== current.id &&
    about.some((d) => d.orderId !== null) &&
    !about.some((d) => d.orderId === null && d.status === 'MANUAL')
  )
}

/** In production, test documents are labelled: they have no legal value. */
export const showsTest = (account: Account | null, doc: Document) =>
  account?.production === true && !doc.production

/** On the exports card. */
export const exportsText = (account: Account) =>
  account.production
    ? 'These files contain only production documents.'
    : 'These files contain only test documents.'
