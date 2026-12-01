import type { Order } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { ArrowLeft, Banknote, CreditCard } from 'lucide-react'
import { useId, useState } from 'react'
import type { ExtraTender, RegisterData, Tender } from '../data'
import { cashSuggestions, money } from '../money'
import { MoneyField } from './money-field'
import { Panel } from './panel'

type Step = 'choose' | 'cash' | 'card'

export interface Paid {
  order: Order
  /** Cash to hand back, from the last cash payment. */
  changeMinor: number
}

/**
 * Take payment for an order: cash, card on a terminal outside Tala, or a method the host adds.
 * Several payments split the bill; each one is recorded before the next. When nothing is left
 * to pay, `onPaid` gets the order (still to be completed).
 */
export function TenderSheet({
  order: initial,
  data,
  extras = [],
  onPaid,
  onClose,
  onError,
}: {
  order: Order
  data: RegisterData
  extras?: ExtraTender[]
  onPaid: (paid: Paid) => void
  /** Closed with the order still open (some or nothing paid). */
  onClose: (order: Order) => void
  onError: (error: unknown) => void
}) {
  const [order, setOrder] = useState(initial)
  const [step, setStep] = useState<Step>('choose')
  const [extra, setExtra] = useState<ExtraTender | null>(null)
  const due = order.balanceDueMinor
  const currency = order.currency
  const [amount, setAmount] = useState<number | null>(due)
  const [tip, setTip] = useState<number | null>(null)
  const [tendered, setTendered] = useState<number | null>(null)
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [lastPaid, setLastPaid] = useState<string | null>(null)
  const refId = useId()

  const towards = amount ?? 0
  const owed = towards + (tip ?? 0)
  const change = step === 'cash' && tendered !== null ? tendered - owed : null
  const validAmount = towards > 0 && towards <= due

  const after = (next: Order, changeMinor: number, label: string) => {
    setOrder(next)
    if (next.balanceDueMinor <= 0) return onPaid({ order: next, changeMinor })
    setLastPaid(`${label}. ${money(next.balanceDueMinor, currency)} left to pay.`)
    setAmount(next.balanceDueMinor)
    setTip(null)
    setTendered(null)
    setReference('')
    setStep('choose')
  }

  const pay = async (method: Tender['method']) => {
    if (!validAmount || (change !== null && change < 0)) return
    setBusy(true)
    try {
      const next = await data.pay(order, {
        id: crypto.randomUUID(),
        method,
        amountMinor: towards,
        tipMinor: tip ?? 0,
        ...(method === 'CARD' && reference.trim() ? { reference: reference.trim() } : {}),
      })
      after(
        next,
        method === 'CASH' && change !== null ? change : 0,
        `${money(towards, currency)} ${method === 'CASH' ? 'cash' : 'card'} taken`,
      )
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  if (extra) {
    return extra.render({
      order,
      onPaid: (next) => {
        setExtra(null)
        after(next, 0, 'Paid')
      },
      onClose: () => setExtra(null),
    })
  }

  const header = (
    <div className="flex flex-col items-center gap-1 py-2">
      <span className="text-sm text-muted-foreground">
        {order.paidMinor > 0 ? 'Left to pay' : `Order ${order.number}`}
      </span>
      <span className="font-heading text-4xl font-semibold tabular-nums" aria-live="polite">
        {money(due, currency)}
      </span>
      {order.paidMinor > 0 && (
        <span className="text-sm text-muted-foreground tabular-nums">
          {money(order.paidMinor, currency)} paid of {money(order.totalMinor, currency)}
        </span>
      )}
    </div>
  )

  const amountField = (
    <div className="flex flex-col gap-2">
      <MoneyField
        label="Towards the bill"
        value={amount}
        onChange={setAmount}
        currency={currency}
      />
      <div className="flex flex-wrap gap-2">
        {[
          ['All', due],
          ['Half', Math.ceil(due / 2)],
          ['A third', Math.ceil(due / 3)],
        ].map(([label, n]) => (
          <Button
            key={label as string}
            variant="outline"
            className="h-11"
            onClick={() => setAmount(n as number)}
          >
            {label} · {money(n as number, currency)}
          </Button>
        ))}
      </div>
      {amount !== null && amount > due && (
        <p className="text-sm text-destructive">More than what's left to pay.</p>
      )}
    </div>
  )

  return (
    <Panel
      onOpenChange={(open) => !open && !busy && onClose(order)}
      title={
        step === 'choose' ? (
          'Take payment'
        ) : (
          <span className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Back"
              onClick={() => setStep('choose')}
            >
              <ArrowLeft />
            </Button>
            {step === 'cash' ? 'Cash' : 'Card'}
          </span>
        )
      }
      footer={
        step === 'cash' ? (
          <Button
            size="touch"
            className="w-full"
            disabled={busy || !validAmount || (change !== null && change < 0)}
            onClick={() => pay('CASH')}
          >
            Take {money(owed, currency)} cash
          </Button>
        ) : step === 'card' ? (
          <Button
            size="touch"
            className="w-full"
            disabled={busy || !validAmount}
            onClick={() => pay('CARD')}
          >
            Approved on the terminal · {money(owed, currency)}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {header}
        {lastPaid && step === 'choose' && (
          <p className="rounded-lg bg-muted p-3 text-center text-sm" role="status">
            {lastPaid}
          </p>
        )}

        {step === 'choose' && (
          <div className="grid gap-2">
            <Button
              size="touch"
              variant="outline"
              className="h-14 justify-start"
              onClick={() => setStep('cash')}
            >
              <Banknote /> Cash
            </Button>
            {data.cardTerminal && (
              <Button
                size="touch"
                variant="outline"
                className="h-14 justify-start"
                onClick={() => setStep('card')}
              >
                <CreditCard /> Card
              </Button>
            )}
            {extras.map((x) => (
              <Button
                key={x.id}
                size="touch"
                variant="outline"
                className="h-14 justify-start"
                onClick={() => setExtra(x)}
              >
                {x.icon} {x.label}
              </Button>
            ))}
            <p className="text-center text-sm text-muted-foreground">
              To split the bill, change the amount on the next screen.
            </p>
          </div>
        )}

        {step === 'cash' && (
          <>
            {amountField}
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Handed over</span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {cashSuggestions(owed, currency).map((n) => (
                  <Button
                    key={n}
                    variant={tendered === n ? 'default' : 'outline'}
                    className="h-12 text-base tabular-nums"
                    onClick={() => setTendered(n)}
                  >
                    {n === owed ? 'Exact' : money(n, currency)}
                  </Button>
                ))}
              </div>
              <MoneyField
                label="Other amount"
                value={tendered}
                onChange={setTendered}
                currency={currency}
              />
            </div>
            <MoneyField
              label="Tip (optional)"
              value={tip}
              onChange={setTip}
              currency={currency}
              placeholder="0"
            />
            {change !== null && (
              <div
                role="status"
                className={`rounded-lg border p-3 text-center font-heading text-2xl font-semibold tabular-nums ${change < 0 ? 'text-destructive' : ''}`}
              >
                {change < 0
                  ? `Short ${money(-change, currency)}`
                  : `Change ${money(change, currency)}`}
              </div>
            )}
          </>
        )}

        {step === 'card' && (
          <>
            <p className="text-sm text-muted-foreground">
              Charge {money(owed, currency)} on the card terminal, then record it here once it's
              approved.
            </p>
            {amountField}
            <MoneyField
              label="Tip (optional)"
              value={tip}
              onChange={setTip}
              currency={currency}
              placeholder="0"
            />
            <div className="flex flex-col gap-1.5">
              <label htmlFor={refId} className="text-sm font-medium">
                Approval code or last digits (optional)
              </label>
              <Input
                id={refId}
                className="h-12 text-base"
                maxLength={64}
                autoComplete="off"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </div>
          </>
        )}
      </div>
    </Panel>
  )
}
