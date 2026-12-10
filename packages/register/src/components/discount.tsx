import type { Order } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { useId, useState } from 'react'
import type { RegisterDiscounts } from '../data'
import { money } from '../money'
import { MoneyField } from './money-field'
import { Panel } from './panel'

const WHOLE = 'order'
const PERCENTS = [10, 15, 20, 50, 100]

const approvalNeeded = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === 'approval_required'

/**
 * Take an amount or a percentage off the order or one line, with a reason. Over the staff limit
 * the server asks for a manager's PIN; the sheet shows the PIN field and tries again.
 */
export function DiscountSheet({
  order,
  discounts,
  onDone,
  onClose,
  onError,
}: {
  order: Order
  discounts: RegisterDiscounts
  onDone: (order: Order) => void
  onClose: () => void
  onError: (error: unknown) => void
}) {
  const currency = order.currency
  const lines = order.lines.filter((l) => !l.voidedAt && l.lineTotalMinor - l.discountMinor > 0)
  const [target, setTarget] = useState(WHOLE)
  const [kind, setKind] = useState<'PERCENT' | 'AMOUNT'>('PERCENT')
  const [percent, setPercent] = useState('10')
  const [amount, setAmount] = useState<number | null>(null)
  const [reason, setReason] = useState(discounts.reasons[0] ?? '')
  const [other, setOther] = useState(false)
  const [pin, setPin] = useState('')
  const [approval, setApproval] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // One id per discount being entered, so a retry (with the PIN) is the same request.
  const [id] = useState(uuidv7)
  const pinId = useId()
  const reasonId = useId()

  const bps = Math.round(Number(percent) * 100)
  const value = kind === 'PERCENT' ? bps : (amount ?? 0)
  const valid =
    reason.trim() !== '' &&
    (kind === 'PERCENT' ? Number.isFinite(bps) && bps >= 1 && bps <= 10_000 : value > 0) &&
    (approval === null || /^\d{4,6}$/.test(pin))

  const left =
    target === WHOLE
      ? order.subtotalMinor + (order.pricesIncludeTax ? order.taxMinor : 0)
      : (() => {
          const l = lines.find((x) => x.id === target)
          return l ? l.lineTotalMinor - l.discountMinor : 0
        })()

  const apply = async () => {
    if (!valid) return
    setBusy(true)
    try {
      const next = await discounts.add(order, {
        id,
        ...(target === WHOLE ? {} : { lineId: target }),
        kind,
        value,
        reason: reason.trim(),
        ...(approval !== null ? { approvalPin: pin } : {}),
      })
      onDone(next)
    } catch (error) {
      if (approvalNeeded(error)) {
        setApproval(error instanceof Error ? error.message : "A manager's approval is needed")
        setPin('')
      } else {
        onError(error)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel
      onOpenChange={(open) => !open && !busy && onClose()}
      title="Discount"
      footer={
        <Button size="touch" className="w-full" disabled={busy || !valid} onClick={apply}>
          {approval !== null ? 'Approve and apply' : 'Apply discount'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">On</span>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={target === WHOLE ? 'default' : 'outline'}
              className="h-11"
              onClick={() => setTarget(WHOLE)}
            >
              Whole order
            </Button>
            {lines.map((l) => (
              <Button
                key={l.id}
                variant={target === l.id ? 'default' : 'outline'}
                className="h-11"
                onClick={() => setTarget(l.id)}
              >
                {l.quantity > 1 ? `${l.quantity}× ` : ''}
                {l.itemName}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <Button
              variant={kind === 'PERCENT' ? 'default' : 'outline'}
              className="h-11 flex-1"
              onClick={() => setKind('PERCENT')}
            >
              Percentage
            </Button>
            <Button
              variant={kind === 'AMOUNT' ? 'default' : 'outline'}
              className="h-11 flex-1"
              onClick={() => setKind('AMOUNT')}
            >
              Amount
            </Button>
          </div>
          {kind === 'PERCENT' ? (
            <div className="flex flex-wrap gap-2">
              {PERCENTS.map((p) => (
                <Button
                  key={p}
                  variant={percent === String(p) ? 'default' : 'outline'}
                  className="h-11 min-w-16"
                  onClick={() => setPercent(String(p))}
                >
                  {p}%
                </Button>
              ))}
              <Input
                aria-label="Other percentage"
                inputMode="decimal"
                className="h-11 w-24"
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
              />
            </div>
          ) : (
            <MoneyField
              label="Amount off"
              value={amount}
              onChange={setAmount}
              currency={currency}
            />
          )}
          <p className="text-sm text-muted-foreground">
            Up to {money(left, currency)} can come off
            {target === WHOLE ? ' the order' : ' this line'}.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Reason</span>
          <div className="flex flex-wrap gap-2">
            {discounts.reasons.map((r) => (
              <Button
                key={r}
                variant={!other && reason === r ? 'default' : 'outline'}
                className="h-11"
                onClick={() => {
                  setOther(false)
                  setReason(r)
                }}
              >
                {r}
              </Button>
            ))}
            <Button
              variant={other ? 'default' : 'outline'}
              className="h-11"
              onClick={() => {
                setOther(true)
                setReason('')
              }}
            >
              Other
            </Button>
          </div>
          {other && (
            <Input
              id={reasonId}
              aria-label="Reason"
              className="h-11"
              maxLength={100}
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </div>

        {approval !== null && (
          <div
            className="flex flex-col gap-2 rounded-lg border border-primary/40 p-3"
            role="status"
          >
            <label htmlFor={pinId} className="text-sm font-medium">
              {approval}
            </label>
            <Input
              id={pinId}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className="h-11"
              placeholder="Manager's PIN"
              maxLength={6}
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
            />
          </div>
        )}
      </div>
    </Panel>
  )
}
