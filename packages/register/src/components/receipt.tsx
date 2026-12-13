import type { Order } from '@talajs/contracts'
import { lineDiscountLabel } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { QrCode } from '@talajs/ui/components/qr-code'
import { CheckCircle2 } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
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
        {order.fiscal && (
          <div className="flex flex-col items-center gap-2 border-t pt-3 text-xs" data-fiscal>
            <span className="font-medium">{order.fiscal.label}</span>
            <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              {(order.fiscal.receipt.length
                ? order.fiscal.receipt
                : [{ label: 'Number', value: order.fiscal.number ?? order.fiscal.externalId }]
              ).map((l) => (
                <Fragment key={l.label}>
                  <dt className="text-muted-foreground">{l.label}</dt>
                  <dd className="text-right break-all">{l.value}</dd>
                </Fragment>
              ))}
            </dl>
            {order.fiscal.qrUrl && <QrCode value={order.fiscal.qrUrl} size={128} />}
          </div>
        )}
      </div>
    </Panel>
  )
}
