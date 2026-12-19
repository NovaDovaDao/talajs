import type { Order, PaymentType, TaxProfile } from '@talajs/contracts'
import { redemptionValueMinor, uuidv7 } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Banknote,
  Building2,
  CreditCard,
  HandCoins,
  Minus,
  Percent,
  Plus,
  Sparkles,
  Ticket,
  UserRound,
  X,
} from 'lucide-react'
import { useId, useState } from 'react'
import type { ExtraTender, RegisterData, Tender } from '../data'
import type { DisplayQr } from '../display'
import { cashSuggestions, money } from '../money'
import { BuyerSheet, buyerLabel } from './buyer'
import { CustomerSheet, customerLabel } from './customer'
import { DiscountSheet } from './discount'
import { MoneyField } from './money-field'
import { Panel } from './panel'

type Step = 'choose' | 'cash' | PaymentType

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
  paymentTypes,
  extras = [],
  buyer = null,
  onBuyer,
  onPaid,
  onClose,
  onError,
  onOrder,
  onQr,
}: {
  order: Order
  data: RegisterData
  /** The business's payment types, offered after Cash. */
  paymentTypes: PaymentType[]
  extras?: ExtraTender[]
  /** The business invoiced, when the sale gets a business invoice (`data.invoices`). */
  buyer?: TaxProfile | null
  onBuyer?: (buyer: TaxProfile | null) => void
  onPaid: (paid: Paid) => void
  /** Closed with the order still open (some or nothing paid). */
  onClose: (order: Order) => void
  onError: (error: unknown) => void
  /** The order changed here (a payment, a discount): for the customer display. */
  onOrder?: (order: Order) => void
  /** A checkout's QR code to show on the customer display, or null to take it down. */
  onQr?: (qr: DisplayQr | null) => void
}) {
  const [order, setOrder] = useState(initial)
  const [step, setStep] = useState<Step>('choose')
  const [extra, setExtra] = useState<ExtraTender | null>(null)
  const [picking, setPicking] = useState(false)
  const [discounting, setDiscounting] = useState(false)
  const [findingCustomer, setFindingCustomer] = useState(false)
  /** The amount to take off with points; null when that field is closed. */
  const [spending, setSpending] = useState<number | null>(null)
  /** The promo code being typed; null when the field is closed. */
  const [code, setCode] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)
  const codeId = useId()
  const due = order.balanceDueMinor
  const currency = order.currency
  const [amount, setAmount] = useState<number | null>(due)
  const [tip, setTip] = useState<number | null>(null)
  const [tendered, setTendered] = useState<number | null>(null)
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [lastPaid, setLastPaid] = useState<string | null>(null)
  /** Splitting evenly: into how many, and how many have paid their share here. */
  const [split, setSplit] = useState<{ ways: number; paid: number } | null>(null)
  const refId = useId()
  /** One guest's share of what's left: the rest split between those still to pay. */
  const share = (balance: number, s: { ways: number; paid: number }) =>
    Math.ceil(balance / Math.max(s.ways - s.paid, 1))

  const towards = amount ?? 0
  const owed = towards + (tip ?? 0)
  const change = step === 'cash' && tendered !== null ? tendered - owed : null
  const validAmount = towards > 0 && towards <= due

  const after = (next: Order, changeMinor: number, label: string) => {
    setOrder(next)
    onOrder?.(next)
    if (next.balanceDueMinor <= 0) return onPaid({ order: next, changeMinor })
    setLastPaid(`${label}. ${money(next.balanceDueMinor, currency)} left to pay.`)
    const nextSplit = split && { ways: split.ways, paid: Math.min(split.paid + 1, split.ways - 1) }
    setSplit(nextSplit)
    setAmount(nextSplit ? share(next.balanceDueMinor, nextSplit) : next.balanceDueMinor)
    setTip(null)
    setTendered(null)
    setReference('')
    setStep('choose')
  }

  /** The order changed (a discount): the amount follows the new balance. */
  const changed = (next: Order) => {
    setOrder(next)
    onOrder?.(next)
    setAmount(split ? share(next.balanceDueMinor, split) : next.balanceDueMinor)
    setTendered(null)
  }
  const splitInto = (ways: number) => {
    const next = ways < 2 ? null : { ways, paid: Math.min(split?.paid ?? 0, ways - 1) }
    setSplit(next)
    setAmount(next ? share(due, next) : due)
  }
  const removeDiscount = async (discountId: string) => {
    if (!data.discounts) return
    setBusy(true)
    try {
      changed(await data.discounts.remove(order, discountId))
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  const applyCode = async () => {
    const applyIt = data.discounts?.applyCode
    if (!applyIt || !code?.trim()) return
    setBusy(true)
    setCodeError(null)
    try {
      changed(await applyIt(order, code.trim()))
      setCode(null)
    } catch (error) {
      setCodeError(error instanceof Error ? error.message : "That code didn't work.")
    } finally {
      setBusy(false)
    }
  }

  const loyalty = data.customers?.loyalty
  const program = useQuery({
    queryKey: ['register', data.key, 'loyalty'],
    queryFn: () => (loyalty ? loyalty.program() : null),
    enabled: !!loyalty,
  })
  const pointsOn = program.data?.active === true
  const balance = order.customer?.loyaltyPoints ?? 0
  const pointsWorth = pointsOn
    ? redemptionValueMinor(program.data?.redemptionRate ?? 1, balance, currency)
    : 0
  const maxPoints = Math.min(pointsWorth, due)

  const attach = async (customerId: string | null) => {
    if (!data.customers) return
    setBusy(true)
    try {
      changed(await data.customers.attach(order, customerId))
      setFindingCustomer(false)
      setSpending(null)
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  const spendPoints = async () => {
    if (!loyalty || !spending || spending > maxPoints) return
    setBusy(true)
    try {
      changed(await loyalty.redeem(order, { id: uuidv7(), amountMinor: spending }))
      setSpending(null)
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  const type = typeof step === 'object' ? step : null
  const needsReference = type?.requireReference === true && !reference.trim()

  const pay = async () => {
    if (!validAmount || (change !== null && change < 0) || needsReference) return
    setBusy(true)
    try {
      const tender: Tender = type
        ? {
            id: uuidv7(),
            method: type.method,
            paymentTypeId: type.id,
            amountMinor: towards,
            tipMinor: tip ?? 0,
            ...(reference.trim() ? { reference: reference.trim() } : {}),
          }
        : { id: uuidv7(), method: 'CASH', amountMinor: towards, tipMinor: tip ?? 0 }
      const next = await data.pay(order, tender)
      after(
        next,
        !type && change !== null ? change : 0,
        `${money(towards, currency)} ${type ? type.name : 'cash'} taken`,
      )
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  if (picking && data.invoices) {
    return (
      <BuyerSheet
        invoices={data.invoices}
        dataKey={data.key}
        onPick={(p) => {
          onBuyer?.(p)
          setPicking(false)
        }}
        onClose={() => setPicking(false)}
        onError={onError}
      />
    )
  }

  if (findingCustomer && data.customers) {
    return (
      <CustomerSheet
        customers={data.customers}
        dataKey={data.key}
        onPick={(c) => void attach(c.id)}
        onClose={() => setFindingCustomer(false)}
        onError={onError}
      />
    )
  }

  if (discounting && data.discounts) {
    return (
      <DiscountSheet
        order={order}
        discounts={data.discounts}
        onDone={(next) => {
          changed(next)
          setDiscounting(false)
        }}
        onClose={() => setDiscounting(false)}
        onError={onError}
      />
    )
  }

  if (extra) {
    return extra.render({
      order,
      onPaid: (next) => {
        setExtra(null)
        onQr?.(null)
        after(next, 0, 'Paid')
      },
      onClose: () => {
        setExtra(null)
        onQr?.(null)
      },
      showOnDisplay: (qr) => onQr?.(qr),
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
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="h-11" onClick={() => splitInto(1)}>
          All · {money(due, currency)}
        </Button>
        <div className="flex items-center gap-1 rounded-lg border p-0.5">
          <Button
            size="icon-touch"
            variant="ghost"
            aria-label="Split between fewer"
            disabled={!split}
            onClick={() => splitInto((split?.ways ?? 1) - 1)}
          >
            <Minus />
          </Button>
          <span className="min-w-24 text-center text-sm tabular-nums" data-split>
            {split ? `Split ${split.ways} ways` : 'Split evenly'}
          </span>
          <Button
            size="icon-touch"
            variant="ghost"
            aria-label="Split between more"
            disabled={(split?.ways ?? 1) >= 20}
            onClick={() => splitInto((split?.ways ?? 1) + 1)}
          >
            <Plus />
          </Button>
        </div>
      </div>
      {split && (
        <p className="text-sm text-muted-foreground tabular-nums">
          Guest {split.paid + 1} of {split.ways} · {money(share(due, split), currency)} each
        </p>
      )}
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
            {type ? type.name : 'Cash'}
          </span>
        )
      }
      footer={
        step === 'cash' ? (
          <Button
            size="touch"
            className="w-full"
            disabled={busy || !validAmount || (change !== null && change < 0)}
            onClick={pay}
          >
            Take {money(owed, currency)} cash
          </Button>
        ) : type ? (
          <Button
            size="touch"
            className="w-full"
            disabled={busy || !validAmount || needsReference}
            onClick={pay}
          >
            {type.method === 'CARD'
              ? `Approved on the terminal · ${money(owed, currency)}`
              : `Record ${money(owed, currency)} ${type.name}`}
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

        {step === 'choose' && data.customers && (
          <div className="flex flex-col gap-2 rounded-lg border p-3" data-customer>
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">Customer</span>
                <span className="truncate text-sm font-medium">
                  {order.customer ? customerLabel(order.customer) : 'None'}
                </span>
                {order.customer && pointsOn && (
                  <span className="text-xs text-muted-foreground tabular-nums" data-points>
                    {balance} points
                    {pointsWorth > 0 ? ` · worth ${money(pointsWorth, currency)}` : ''}
                  </span>
                )}
              </span>
              {order.customer ? (
                <span className="flex gap-1">
                  {pointsOn && maxPoints > 0 && spending === null && (
                    <Button
                      variant="outline"
                      className="h-11"
                      disabled={busy}
                      onClick={() => setSpending(maxPoints)}
                    >
                      <Sparkles /> Use points
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className="h-11"
                    disabled={busy}
                    onClick={() => void attach(null)}
                  >
                    Remove
                  </Button>
                </span>
              ) : (
                <Button
                  variant="outline"
                  className="h-11"
                  disabled={busy}
                  onClick={() => setFindingCustomer(true)}
                >
                  <UserRound /> Add customer
                </Button>
              )}
            </div>
            {spending !== null && (
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void spendPoints()
                }}
              >
                <MoneyField
                  label="Take off with points"
                  value={spending}
                  onChange={(v) => setSpending(v ?? 0)}
                  currency={currency}
                />
                {spending > maxPoints && (
                  <p className="text-sm text-destructive">At most {money(maxPoints, currency)}.</p>
                )}
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    className="h-11 flex-1"
                    disabled={busy || spending <= 0 || spending > maxPoints}
                  >
                    Take {money(spending, currency)} off
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-11"
                    onClick={() => setSpending(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}

        {step === 'choose' && data.discounts && (
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            {order.discounts.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">
                  {d.label}
                  {d.code && <span className="text-muted-foreground"> · {d.code}</span>}
                  {d.lineId && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {order.lines.find((l) => l.id === d.lineId)?.itemName}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1">
                  <span className="tabular-nums text-primary">
                    −{money(d.amountMinor, currency)}
                  </span>
                  {(d.source === 'MANUAL' || d.source === 'LOYALTY' || d.code) && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${d.label}`}
                      disabled={busy}
                      onClick={() => removeDiscount(d.id)}
                    >
                      <X />
                    </Button>
                  )}
                </span>
              </div>
            ))}
            {code !== null && (
              <form
                className="flex flex-col gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void applyCode()
                }}
              >
                <label htmlFor={codeId} className="text-xs text-muted-foreground">
                  Promo code
                </label>
                <div className="flex gap-2">
                  <Input
                    id={codeId}
                    className="h-11 uppercase"
                    autoFocus
                    autoComplete="off"
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value)
                      setCodeError(null)
                    }}
                  />
                  <Button type="submit" className="h-11" disabled={busy || !code.trim()}>
                    Apply
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-11"
                    onClick={() => {
                      setCode(null)
                      setCodeError(null)
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                {codeError && (
                  <p className="text-sm text-destructive" role="alert">
                    {codeError}
                  </p>
                )}
              </form>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="h-11 flex-1"
                disabled={busy || due <= 0}
                onClick={() => setDiscounting(true)}
              >
                <Percent /> Discount
              </Button>
              {data.discounts.applyCode && code === null && (
                <Button
                  variant="outline"
                  className="h-11 flex-1"
                  disabled={busy || due <= 0}
                  onClick={() => setCode('')}
                >
                  <Ticket /> Code
                </Button>
              )}
            </div>
          </div>
        )}

        {step === 'choose' && data.invoices && onBuyer && (
          <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-xs text-muted-foreground">Invoice</span>
              <span className="truncate text-sm font-medium" data-buyer>
                {buyer ? buyerLabel(buyer) : 'Consumer'}
              </span>
            </span>
            {buyer ? (
              <Button variant="ghost" className="h-11" onClick={() => onBuyer(null)}>
                Remove
              </Button>
            ) : (
              <Button variant="outline" className="h-11" onClick={() => setPicking(true)}>
                <Building2 /> Business invoice
              </Button>
            )}
          </div>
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
            {paymentTypes.map((t) => (
              <Button
                key={t.id}
                size="touch"
                variant="outline"
                className="h-14 justify-start"
                onClick={() => setStep(t)}
              >
                {t.method === 'CARD' ? <CreditCard /> : <HandCoins />} {t.name}
              </Button>
            ))}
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

        {type && (
          <>
            <p className="text-sm text-muted-foreground">
              {type.method === 'CARD'
                ? `Charge ${money(owed, currency)} on the card terminal, then record it here once it's approved.`
                : `Take ${money(owed, currency)} by ${type.name}, then record it here.`}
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
                {type.method === 'CARD' ? 'Approval code or last digits' : 'Reference'}
                {type.requireReference ? '' : ' (optional)'}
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
