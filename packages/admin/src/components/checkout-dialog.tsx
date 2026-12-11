import type { Order, PaymentModule, PaymentPreview } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import type { DisplayQr } from '@talajs/register'
import { Button } from '@talajs/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@talajs/ui/components/dialog'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { QrCode } from '@talajs/ui/components/qr-code'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Copy, Gift, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { MoneyInput } from '@/components/money-input'
import { money } from '@/lib/format'
import { checkoutUrl } from '@/lib/payments'
import { errorMessage } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

/**
 * Take a payment the customer completes on their phone (USDC, …): choose the amount, show a QR
 * code, and wait. The order is polled until the payment settles, is canceled, or expires.
 */
export function CheckoutDialog({
  order,
  module,
  onPaid,
  onClose,
  onQr,
}: {
  order: Order
  module: PaymentModule
  onPaid?: (order: Order) => void
  onClose: () => void
  /** The QR code to show on the customer display while it's here (null takes it down). */
  onQr?: (qr: DisplayQr | null) => void
}) {
  const { api } = useApp()
  const tenant = useTenant()
  const client = useQueryClient()
  const due = order.balanceDueMinor
  const [amount, setAmount] = useState<number | null>(due)
  const [tip, setTip] = useState<number | null>(0)
  const [paymentId, setPaymentId] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const done = useRef(false)
  const confirmed = useRef(false)
  const [confirming, setConfirming] = useState(false)
  const [reference, setReference] = useState('')

  const live = useQuery({
    queryKey: ['t', tenant.tenantId, 'checkout', order.id],
    // Asks the provider when the module needs it (a payment page it hosts); otherwise just reads.
    queryFn: () => api.post<Order>(tenant.path(`/orders/${order.id}/payments/${paymentId}/check`)),
    enabled: paymentId !== null && !confirmed.current,
    refetchInterval: 3000,
    // Keep watching even if the cashier switches to another window or tab.
    refetchIntervalInBackground: true,
  })
  const payment = live.data?.payments.find((p) => p.id === paymentId)

  // Promotions for paying this way ("a free espresso with USDC"), shown before the customer pays.
  // They apply when the whole balance is paid this way; the server takes the reduced balance.
  const preview = useQuery({
    queryKey: ['t', tenant.tenantId, 'payment-preview', order.id, order.version, module.provider],
    queryFn: () =>
      api.post<PaymentPreview>(tenant.path(`/orders/${order.id}/payment-preview`), {
        method: module.methods[0],
        provider: module.provider,
      }),
    enabled: paymentId === null,
  })
  const offers = preview.data?.promotions ?? []
  const withOffers = offers.length > 0 ? (preview.data?.balanceDueMinor ?? due) : due
  const edited = useRef(false)
  useEffect(() => {
    if (!edited.current && offers.length > 0) setAmount(withOffers)
  }, [offers.length, withOffers])
  const applied = live.data?.discounts.filter((d) => d.paymentId === paymentId) ?? []
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!paymentId) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [paymentId])

  useEffect(() => {
    if (!payment || done.current || !live.data) return
    if (payment.status === 'SUCCESS') {
      done.current = true
      toast.success(
        `Paid ${money(payment.amountMinor + payment.tipMinor, payment.currency)} with ${module.label}`,
      )
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
      onPaid?.(live.data)
    }
  }, [payment, live.data, client, tenant.tenantId, onPaid, module.label])

  const start = async () => {
    setStarting(true)
    try {
      const id = uuidv7()
      await api.post<Order>(tenant.path(`/orders/${order.id}/payments`), {
        id,
        method: module.methods[0],
        provider: module.provider,
        amountMinor: amount,
        tipMinor: tip ?? 0,
        expectedVersion: order.version,
      })
      setPaymentId(id)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setStarting(false)
    }
  }
  /** A manager saw the payment at the provider, but its confirmation didn't arrive. */
  const confirmByHand = async () => {
    if (!paymentId) return
    try {
      const paid = await api.post<Order>(
        tenant.path(`/orders/${order.id}/payments/${paymentId}/confirm-by-hand`),
        { reference: reference.trim() },
      )
      confirmed.current = true
      done.current = true
      toast.success('Recorded as paid')
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
      onPaid?.(paid)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  const cancel = async () => {
    if (paymentId && payment?.status === 'PENDING') {
      await api
        .post(tenant.path(`/orders/${order.id}/payments/${paymentId}/cancel`))
        .catch(() => {})
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
    }
    onClose()
  }

  const canConfirm = tenant.can('MANAGER')
  const url = payment?.checkoutToken ? checkoutUrl(payment.checkoutToken) : null
  const expiresAt = payment?.expiresAt ?? null
  // The customer scans it from their side of the counter, when a display is open.
  useEffect(() => {
    if (!onQr) return
    onQr(url ? { url, label: module.label, expiresAt } : null)
    return () => onQr(null)
  }, [onQr, url, module.label, expiresAt])
  const left = payment?.expiresAt ? Math.max(0, new Date(payment.expiresAt).getTime() - now) : 0
  const clock = `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{module.label}</DialogTitle>
          <DialogDescription>Balance due {money(withOffers, order.currency)}</DialogDescription>
        </DialogHeader>

        {!paymentId ? (
          <div className="flex flex-col gap-4">
            {offers.length > 0 && (
              <div className="flex gap-3 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
                <Gift className="mt-0.5 size-4 shrink-0 text-primary" />
                <div>
                  {offers.map((o) => (
                    <p key={o.id} className="font-medium">
                      {o.name}
                      <span className="text-muted-foreground">
                        {' '}
                        · −{money(o.discountMinor, order.currency)}
                      </span>
                    </p>
                  ))}
                  <p className="text-muted-foreground">
                    When the whole balance is paid with {module.label}.
                    {withOffers < due && ` Was ${money(due, order.currency)}.`}
                  </p>
                </div>
              </div>
            )}
            <Field>
              <FieldLabel htmlFor="co-amount">Towards the bill</FieldLabel>
              <MoneyInput
                id="co-amount"
                value={amount}
                onChange={(v) => {
                  edited.current = true
                  setAmount(v)
                }}
                currency={order.currency}
              />
              <FieldDescription>
                Less than the balance for a split payment
                {offers.length > 0 ? ', without the promotion' : ''}.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="co-tip">Tip</FieldLabel>
              <MoneyInput id="co-tip" value={tip} onChange={setTip} currency={order.currency} />
            </Field>
          </div>
        ) : payment?.status === 'SUCCESS' ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <CheckCircle2 className="size-12 text-green-600" />
            <p className="font-heading text-lg font-semibold">Paid</p>
          </div>
        ) : payment && payment.status !== 'PENDING' ? (
          <p className="text-sm text-destructive">
            {payment.status === 'CANCELED'
              ? `Not paid: ${payment.failureReason ?? 'canceled'}.`
              : `The payment failed: ${payment.failureReason ?? 'unknown reason'}.`}
          </p>
        ) : url ? (
          <div className="flex flex-col items-center gap-3">
            <p className="font-heading text-2xl font-semibold">
              {money(
                payment ? payment.amountMinor + payment.tipMinor : (amount ?? 0) + (tip ?? 0),
                order.currency,
              )}
            </p>
            {applied.length > 0 && (
              <p className="flex items-center gap-1.5 text-sm text-primary">
                <Gift className="size-4" />
                Includes {[...new Set(applied.map((d) => d.label))].join(', ')}
              </p>
            )}
            <QrCode value={url} />
            <p className="text-center text-sm text-muted-foreground">
              {module.checkoutHint ?? 'Ask the customer to scan this with their phone.'}
            </p>
            <p className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" /> Waiting for payment · {clock}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                navigator.clipboard?.writeText(url).then(() => toast.success('Link copied'))
              }
            >
              <Copy /> Copy link
            </Button>
          </div>
        ) : (
          <Loader2 className="mx-auto size-6 animate-spin" />
        )}

        <DialogFooter>
          {!paymentId ? (
            <>
              <Button variant="outline" onClick={onClose}>
                Back
              </Button>
              <Button onClick={start} disabled={starting || !amount || amount <= 0 || amount > due}>
                Show QR code
              </Button>
            </>
          ) : payment?.status === 'PENDING' || !payment ? (
            <div className="flex w-full flex-col gap-2">
              {canConfirm && confirming && (
                <div className="flex flex-col gap-2 rounded-md border p-3">
                  <label htmlFor="co-ref" className="text-sm font-medium">
                    Paid, but no confirmation? Enter the reference from {module.label}
                  </label>
                  <Input
                    id="co-ref"
                    value={reference}
                    maxLength={64}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="Authorization code"
                  />
                  <Button disabled={!reference.trim()} onClick={confirmByHand}>
                    Record as paid
                  </Button>
                </div>
              )}
              <div className="flex justify-end gap-2">
                {canConfirm && !confirming && payment && (
                  <Button variant="ghost" onClick={() => setConfirming(true)}>
                    Confirm by hand
                  </Button>
                )}
                <Button variant="outline" onClick={cancel}>
                  Cancel payment
                </Button>
              </div>
            </div>
          ) : (
            <Button onClick={onClose}>Close</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
