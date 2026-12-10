import { formatMoney } from '@talajs/contracts'

export interface ReceiptData {
  tenantName: string
  storeName: string
  timezone: string
  order: {
    id: string
    number: string
    currency: string
    /** Tax is inside the prices: show "Includes tax" instead of adding it. */
    pricesIncludeTax?: boolean
    subtotalMinor: number
    taxMinor: number
    totalMinor: number
    tipMinor: number
    completedAt: Date | null
    lines: {
      itemName: string
      variantName: string | null
      quantity: number
      lineTotalMinor: number
      modifiers: { name: string }[]
      /** Taken off the line (a promotion), and what to call it. */
      discountMinor?: number
      discountLabel?: string
    }[]
    /** `label`: how to name it, e.g. "Cash", "Card", "Wompi". */
    payments: { method: string; label?: string; amountMinor: number; tipMinor: number }[]
  }
  /** The sale's tax document (an electronic invoice), when the business issues them. */
  fiscal?: {
    /** The document type, e.g. "Factura". */
    label: string
    lines: { label: string; value: string }[]
    /** The authority's public lookup for it. */
    qrUrl: string | null
  } | null
}

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  )

/** A plain, dependency-free receipt. Pass your own `render` to `createTalaConsumer` to brand it. */
export function renderReceipt({
  tenantName,
  storeName,
  timezone,
  order,
  fiscal,
}: ReceiptData): RenderedEmail {
  const money = (minor: number) => formatMoney(minor, order.currency)
  const when = order.completedAt
    ? new Intl.DateTimeFormat('en', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: timezone,
      }).format(order.completedAt)
    : ''
  const lines = order.lines.flatMap((l) => {
    const name = [l.itemName, l.variantName].filter(Boolean).join(' ')
    const mods = l.modifiers.map((m) => m.name).join(', ')
    const line = {
      label: `${l.quantity} × ${name}${mods ? ` (${mods})` : ''}`,
      amount: money(l.lineTotalMinor),
    }
    return l.discountMinor
      ? [
          line,
          { label: `  ${l.discountLabel ?? 'Discount'}`, amount: `−${money(l.discountMinor)}` },
        ]
      : [line]
  })
  const totals: [string, string][] = order.pricesIncludeTax
    ? [
        ['Total', money(order.totalMinor)],
        ...(order.taxMinor > 0
          ? [['Includes tax', money(order.taxMinor)] as [string, string]]
          : []),
      ]
    : [
        ['Subtotal', money(order.subtotalMinor)],
        ['Tax', money(order.taxMinor)],
        ['Total', money(order.totalMinor)],
      ]
  if (order.tipMinor > 0) totals.push(['Tip', money(order.tipMinor)])
  const paid = order.payments.map(
    (p) =>
      [`Paid (${p.label ?? p.method.toLowerCase()})`, money(p.amountMinor + p.tipMinor)] as [
        string,
        string,
      ],
  )

  const subject = `Your receipt from ${storeName} (order ${order.number})`
  const text = [
    tenantName === storeName ? storeName : `${tenantName} · ${storeName}`,
    `Order ${order.number}${when ? ` · ${when}` : ''}`,
    '',
    ...lines.map((l) => `${l.label}  ${l.amount}`),
    '',
    ...[...totals, ...paid].map(([k, v]) => `${k}: ${v}`),
    '',
    ...(fiscal
      ? [
          fiscal.label,
          ...fiscal.lines.map((l) => `${l.label}: ${l.value}`),
          ...(fiscal.qrUrl ? [`Check it: ${fiscal.qrUrl}`] : []),
          '',
        ]
      : []),
    'Thank you!',
  ].join('\n')

  const row = (k: string, v: string, bold = false) =>
    `<tr><td style="padding:4px 0">${bold ? `<b>${escapeHtml(k)}</b>` : escapeHtml(k)}</td><td style="padding:4px 0;text-align:right">${bold ? `<b>${escapeHtml(v)}</b>` : escapeHtml(v)}</td></tr>`
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#222">
<h2 style="margin-bottom:0">${escapeHtml(storeName)}</h2>
<p style="margin-top:4px;color:#666">Order ${escapeHtml(order.number)}${when ? ` · ${escapeHtml(when)}` : ''}</p>
<table style="width:100%;border-collapse:collapse">${lines.map((l) => row(l.label, l.amount)).join('')}</table>
<hr style="border:none;border-top:1px solid #ddd">
<table style="width:100%;border-collapse:collapse">${totals.map(([k, v]) => row(k, v, k === 'Total')).join('')}${paid.map(([k, v]) => row(k, v)).join('')}</table>
${
  fiscal
    ? `<hr style="border:none;border-top:1px solid #ddd"><p style="margin-bottom:4px"><b>${escapeHtml(fiscal.label)}</b></p>
<table style="width:100%;border-collapse:collapse;font-size:13px">${fiscal.lines.map((l) => row(l.label, l.value)).join('')}</table>${
        fiscal.qrUrl
          ? `<p style="font-size:13px"><a href="${escapeHtml(fiscal.qrUrl)}">Check this document with the tax authority</a></p>`
          : ''
      }`
    : ''
}
<p>Thank you!</p>
</body></html>`
  return { subject, html, text }
}
