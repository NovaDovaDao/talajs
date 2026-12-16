import { formatMoney } from '@talajs/contracts'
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
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  )

/** A plain, dependency-free email. Pass your own `render` to `createTalaConsumer` to brand it. */
export function renderOnlineEmail(data: OnlineEmailData): RenderedEmail {
  const { order, storeName, timezone } = data
  const time = (d: Date) =>
    new Intl.DateTimeFormat('en', { timeStyle: 'short', timeZone: timezone }).format(d)
  const total = formatMoney(order.totalMinor, order.currency)
  const pickup = order.pickupAt
    ? `Pickup at ${time(order.pickupAt)}.`
    : 'Pickup as soon as it is ready.'
  const hi = order.contactName ? `Hi ${order.contactName},` : 'Hi,'
  const n = order.number

  const content: Record<OnlineEmailKind, { subject: string; body: string[]; button: string }> = {
    placed: {
      subject: `Order ${n}: pay to confirm it`,
      body: [
        `Thanks for your order at ${storeName}. It's confirmed once it's paid.`,
        `Pay by ${time(order.paymentDueAt)}, or it will be canceled. ${pickup}`,
      ],
      button: 'Pay now',
    },
    reminder: {
      subject: `Order ${n}: your payment didn't go through`,
      body: [
        `Your payment for order ${n} didn't go through, so we haven't started it yet.`,
        `You can try again until ${time(order.paymentDueAt)}.`,
      ],
      button: 'Try again',
    },
    paid: {
      subject: `Order ${n}: we've got it`,
      body: [`Your order is paid and ${storeName} is on it. ${pickup}`],
      button: 'See your order',
    },
    ready: {
      subject: `Order ${n} is ready`,
      body: [`Your order is ready for pickup at ${storeName}.`],
      button: 'See your order',
    },
    canceled: {
      subject: `Order ${n} was canceled`,
      body: [
        `We canceled your order at ${storeName}${data.reason ? `: ${data.reason}` : '.'}`,
        data.refunded
          ? 'Your payment is being refunded the way you paid. It can take a few days to show.'
          : "You weren't charged.",
      ],
      button: 'See your order',
    },
  }
  const { subject, body, button } = content[data.kind]
  const lines = order.lines.map((l) => `${l.quantity} × ${l.name}`)

  const text = [
    hi,
    '',
    ...body,
    '',
    ...lines,
    `Total: ${total}`,
    '',
    `${button}: ${order.statusUrl}`,
  ].join('\n')

  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#222">
<h2 style="margin-bottom:0">${escapeHtml(storeName)}</h2>
<p style="margin-top:4px;color:#666">Order ${escapeHtml(n)}</p>
<p>${escapeHtml(hi)}</p>
${body.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${escapeHtml(order.statusUrl)}" style="background:#222;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(button)}</a></p>
<table style="width:100%;border-collapse:collapse">${lines.map((l) => `<tr><td style="padding:4px 0">${escapeHtml(l)}</td></tr>`).join('')}<tr><td style="padding:8px 0;border-top:1px solid #ddd"><b>Total: ${escapeHtml(total)}</b></td></tr></table>
</body></html>`
  return { subject, html, text }
}
