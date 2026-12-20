import { createTranslator, type ShopLocalePack } from '@talajs/contracts'
import type { RenderedEmail } from './receipt.js'

/** The emails an online order's customer gets (docs/design/online-ordering.md §5). */
export type OnlineEmailKind = 'placed' | 'reminder' | 'paid' | 'ready' | 'canceled'

export interface OnlineEmailData {
  kind: OnlineEmailKind
  tenantName: string
  storeName: string
  timezone: string
  order: {
    number: string
    currency: string
    totalMinor: number
    contactName: string | null
    /** Null: as soon as possible. */
    pickupAt: Date | null
    paymentDueAt: Date
    /** The order's status page: pay, and follow it. */
    statusUrl: string
    lines: { name: string; quantity: number }[]
  }
  /** For `canceled`: why, and whether a refund is on its way. */
  reason?: string | null
  refunded?: boolean
  /** When it's sent: pickup times on another day say the day. Default: now. */
  now?: Date
  /** The language the order was placed in (BCP 47), or null for English. */
  locale?: string | null
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  )

export interface EmailLanguageOptions {
  /** Language packs (`@talajs/contracts/i18n`); English is built in. */
  locales?: readonly ShopLocalePack[] | undefined
}

/**
 * A plain, dependency-free email, in `data.locale` when a pack for it (or its language) is
 * given, else English (docs/design/shop-i18n.md). Pass your own `render` to brand it.
 */
export function renderOnlineEmail(
  data: OnlineEmailData,
  options: EmailLanguageOptions = {},
): RenderedEmail {
  const { order, storeName, timezone } = data
  const tr = createTranslator(data.locale ?? null, { packs: options.locales ?? [] })
  const now = data.now ?? new Date()
  const time = (d: Date) => tr.when(d, timezone, now)
  const total = tr.money(order.totalMinor, order.currency)
  const pickup = order.pickupAt
    ? tr.isToday(order.pickupAt, timezone, now)
      ? tr.t('email.pickupAt', { time: time(order.pickupAt) })
      : tr.t('email.pickupOn', { when: time(order.pickupAt) })
    : tr.t('email.pickupAsap')
  const hi = order.contactName
    ? tr.t('email.hiName', { name: order.contactName })
    : tr.t('email.hi')
  const number = order.number
  const due = time(order.paymentDueAt)

  const content: Record<OnlineEmailKind, { subject: string; body: string[]; button: string }> = {
    placed: {
      subject: tr.t('email.placed.subject', { number }),
      body: [
        tr.t('email.placed.thanks', { store: storeName }),
        tr.t('email.placed.payBy', { time: due, pickup }),
      ],
      button: tr.t('email.placed.button'),
    },
    reminder: {
      subject: tr.t('email.reminder.subject', { number }),
      body: [tr.t('email.reminder.body', { number }), tr.t('email.reminder.until', { time: due })],
      button: tr.t('email.reminder.button'),
    },
    paid: {
      subject: tr.t('email.paid.subject', { number }),
      body: [tr.t('email.paid.body', { store: storeName, pickup })],
      button: tr.t('email.seeOrder'),
    },
    ready: {
      subject: tr.t('email.ready.subject', { number }),
      body: [tr.t('email.ready.body', { store: storeName })],
      button: tr.t('email.seeOrder'),
    },
    canceled: {
      subject: tr.t('email.canceled.subject', { number }),
      body: [
        tr.t('email.canceled.body', { store: storeName, reason: data.reason ?? null }),
        data.refunded ? tr.t('email.canceled.refunded') : tr.t('email.canceled.notCharged'),
      ],
      button: tr.t('email.seeOrder'),
    },
  }
  const { subject, body, button } = content[data.kind]
  const lines = order.lines.map((l) =>
    tr.t('line.quantity', { quantity: l.quantity, name: l.name }),
  )
  const totalLine = tr.t('email.total', { total })

  const text = [hi, '', ...body, '', ...lines, totalLine, '', `${button}: ${order.statusUrl}`].join(
    '\n',
  )

  const html = `<!doctype html><html lang="${escapeHtml(tr.locale)}"><body style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#222">
<h2 style="margin-bottom:0">${escapeHtml(storeName)}</h2>
<p style="margin-top:4px;color:#666">${escapeHtml(tr.t('email.order', { number }))}</p>
<p>${escapeHtml(hi)}</p>
${body.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${escapeHtml(order.statusUrl)}" style="background:#222;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(button)}</a></p>
<table style="width:100%;border-collapse:collapse">${lines.map((l) => `<tr><td style="padding:4px 0">${escapeHtml(l)}</td></tr>`).join('')}<tr><td style="padding:8px 0;border-top:1px solid #ddd"><b>${escapeHtml(totalLine)}</b></td></tr></table>
</body></html>`
  return { subject, html, text }
}

export interface SignInEmailData {
  /** The channel's display name, or the business's name. */
  shopName: string
  code: string
  /** Signs in on the channel's website, when it has one. */
  link: string | null
  /** The language the customer asked in (BCP 47), or null. */
  locale: string | null
}

/** The sign-in code for a shop customer (docs/design/online-ordering-2.md §6), in their language. */
export function renderSignInEmail(
  data: SignInEmailData,
  options: EmailLanguageOptions = {},
): RenderedEmail {
  const tr = createTranslator(data.locale, { packs: options.locales ?? [] })
  const subject = tr.t('email.signIn.subject', { code: data.code, shop: data.shopName })
  const body = [tr.t('email.signIn.body', { shop: data.shopName }), tr.t('email.signIn.ignore')]
  const text = [
    ...body.slice(0, 1),
    '',
    data.code,
    '',
    ...(data.link ? [tr.t('email.signIn.link', { link: data.link }), ''] : []),
    ...body.slice(1),
  ].join('\n')
  const html = `<!doctype html><html lang="${escapeHtml(tr.locale)}"><body style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#222">
<h2>${escapeHtml(data.shopName)}</h2>
<p>${escapeHtml(body[0] ?? '')}</p>
<p style="font-size:32px;letter-spacing:6px;font-weight:600;margin:24px 0">${escapeHtml(data.code)}</p>
${data.link ? `<p style="margin:24px 0"><a href="${escapeHtml(data.link)}" style="background:#222;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(tr.t('email.signIn.button'))}</a></p>` : ''}
<p style="color:#666">${escapeHtml(body[1] ?? '')}</p>
</body></html>`
  return { subject, html, text }
}
