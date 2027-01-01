import type { Order } from '@talajs/contracts'
import { DOCUMENT_TEXT, documentLanguage, lineDiscountLabel } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { QrCode } from '@talajs/ui/components/qr-code'
import { CheckCircle2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { money } from '../money'
import { Panel } from './panel'

/** After a sale: the change to hand back, what was sold and paid, and the host's actions. */
export function ReceiptSheet({
  order,
  changeMinor,
  actions,
  onNext,
  showVariant = () => true,
}: {
  order: Order
  changeMinor: number
  /** Whether to name the size (not for items that only come in one). */
  showVariant?: (variantId: string | null) => boolean
  actions?: ReactNode
  onNext: () => void
}) {
  const c = order.currency
  return (
    <Panel
      onOpenChange={(open) => !open && onNext()}
      title={`Order ${order.number}`}
      footer={
        <div className="flex flex-col gap-2">
          {actions}
          <Button size="touch" className="w-full" onClick={onNext} autoFocus>
            New sale
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-center gap-1 py-2 text-center" role="status">
          <CheckCircle2 className="size-10 text-primary" />
          <span className="font-heading text-xl font-semibold">Paid</span>
          {changeMinor > 0 && (
            <span className="font-heading text-3xl font-semibold tabular-nums">
              Change {money(changeMinor, c)}
            </span>
          )}
        </div>
        <ul className="flex flex-col gap-1 text-sm">
          {order.lines
            .filter((l) => !l.voidedAt)
            .map((l) => (
              <li key={l.id} className="flex flex-wrap gap-x-2">
                <span className="w-6 text-right tabular-nums">{l.quantity}×</span>
                <span className="min-w-0 flex-1">
                  {l.itemName}
                  {l.variantName && showVariant(l.variantId) && ` · ${l.variantName}`}
                  {l.modifiers.length > 0 && (
                    <span className="text-muted-foreground">
                      {' '}
                      ({l.modifiers.map((m) => m.name).join(', ')})
                    </span>
                  )}
                </span>
                <span className="tabular-nums">{money(l.lineTotalMinor, c)}</span>
                {l.discountMinor > 0 && (
                  <span className="basis-full pl-8 text-primary">
                    <span className="flex justify-between gap-2">
                      <span>{lineDiscountLabel(order.discounts, l.id)}</span>
                      <span className="tabular-nums">−{money(l.discountMinor, c)}</span>
                    </span>
                  </span>
                )}
              </li>
            ))}
        </ul>
        <dl className="grid grid-cols-2 gap-1 border-t pt-2 text-sm">
          {!order.pricesIncludeTax && (
            <>
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="text-right tabular-nums">{money(order.taxMinor, c)}</dd>
            </>
          )}
          <dt className="font-semibold">Total</dt>
          <dd className="text-right font-semibold tabular-nums">{money(order.totalMinor, c)}</dd>
          {order.pricesIncludeTax && order.taxMinor > 0 && (
            <>
              <dt className="text-muted-foreground">Includes tax</dt>
              <dd className="text-right tabular-nums">{money(order.taxMinor, c)}</dd>
            </>
          )}
          {order.tipMinor > 0 && (
            <>
              <dt className="text-muted-foreground">Tip</dt>
              <dd className="text-right tabular-nums">{money(order.tipMinor, c)}</dd>
            </>
          )}
          {order.payments
            .filter((p) => p.status === 'SUCCESS')
            .map((p) => (
              <div key={p.id} className="col-span-2 grid grid-cols-2">
                <dt className="text-muted-foreground">{p.label}</dt>
                <dd className="text-right tabular-nums">{money(p.amountMinor + p.tipMinor, c)}</dd>
              </div>
            ))}
        </dl>
        {order.customer && order.loyalty && (
          <p className="border-t pt-3 text-center text-sm" data-loyalty>
            {order.loyalty.earned > 0 ? `+${order.loyalty.earned} points · ` : ''}
            {order.customer.loyaltyPoints} points now
          </p>
        )}
        <TaxReceipt order={order} />
      </div>
    </Panel>
  )
}

/** A code under what it's for: in the document's language, then in English. */
function Code({
  url,
  size,
  language,
  caption,
  hint,
}: {
  url: string
  size: number | string
  language: string
  caption: string[]
  hint?: string[]
}) {
  const lines = (texts: string[], style: string) =>
    texts.map((text, i) => (
      <span key={text} lang={i === 0 ? language : 'en'} className={i === 0 ? style : undefined}>
        {text}
      </span>
    ))
  return (
    <div className="flex w-full flex-col items-center gap-0.5 text-center">
      {lines(caption, 'font-medium')}
      <div className="py-1">
        <QrCode value={url} size={size} label={caption.join(' · ')} />
      </div>
      {hint && lines(hint, '')}
    </div>
  )
}

/**
 * The sale's tax document. Two codes that must not be confused: first and larger, the page where
 * the customer downloads it; after the document's lines, so a camera sees one at a time, the
 * authority's own lookup. It fits the 48 mm that a 58 mm printer prints (181 px).
 */
export function TaxReceipt({ order }: { order: Order }) {
  const { fiscal, documentPage } = order
  if (!fiscal) return null
  const language = documentLanguage(documentPage?.language) ?? 'en'
  const own = DOCUMENT_TEXT[language]
  const { en } = DOCUMENT_TEXT
  const both = (text: string, english: string) => (language === 'en' ? [english] : [text, english])
  return (
    <div className="@container w-full border-t pt-3 text-xs" data-fiscal>
      <div className="flex flex-col items-center gap-6">
        <span className="text-center font-medium" lang={documentPage?.language}>
          {fiscal.label}
        </span>
        {documentPage && (
          <Code
            url={documentPage.url}
            size="clamp(144px, 79cqw, 160px)"
            language={language}
            caption={both(own.pageCaption, en.pageCaption)}
            hint={both(own.pageHint, en.pageHint)}
          />
        )}
        <dl
          className="grid w-full grid-cols-1 gap-x-3 @min-[16rem]:grid-cols-[auto_1fr] @min-[16rem]:gap-y-0.5"
          lang={documentPage?.language}
        >
          {(fiscal.receipt.length
            ? fiscal.receipt
            : [{ label: 'Number', value: fiscal.number ?? fiscal.externalId }]
          ).map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-muted-foreground">{l.label}</dt>
              <dd className="break-all @max-[16rem]:mb-1 @min-[16rem]:text-right">{l.value}</dd>
            </div>
          ))}
        </dl>
        {fiscal.qrUrl && (
          <Code
            url={fiscal.qrUrl}
            size={112}
            language={language}
            caption={both(own.lookupCaption, en.lookupCaption)}
          />
        )}
      </div>
    </div>
  )
}
