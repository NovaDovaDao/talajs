import type { Order, PaymentModule } from '@talajs/contracts'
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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Copy, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { MoneyInput } from '@/components/money-input'
import { QrCode } from '@/components/qr'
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
}: {
  order: Order
  module: PaymentModule
  onPaid?: (order: Order) => void
  onClose: () => void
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

  const live = useQuery({
    queryKey: ['t', tenant.tenantId, 'checkout', order.id],
    queryFn: () => api.get<Order>(tenant.path(`/orders/${order.id}`)),
    enabled: paymentId !== null,
    refetchInterval: 1500,
    // Keep watching even if the cashier switches to another window or tab.
    refetchIntervalInBackground: true,
  })
  const payment = live.data?.payments.find((p) => p.id === paymentId)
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
        `Paid ${money(payment.amountMinor + payment.tipMinor, payment.currency)} in USDC`,
      )
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
      onPaid?.(live.data)
    }
  }, [payment, live.data, client, tenant.tenantId, onPaid])

  const start = async () => {
    setStarting(true)
    try {
      const id = crypto.randomUUID()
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
  const cancel = async () => {
    if (paymentId && payment?.status === 'PENDING') {
      await api
        .post(tenant.path(`/orders/${order.id}/payments/${paymentId}/cancel`))
        .catch(() => {})
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
    }
    onClose()
  }

  const url = payment?.checkoutToken ? checkoutUrl(payment.checkoutToken) : null
  const left = payment?.expiresAt ? Math.max(0, new Date(payment.expiresAt).getTime() - now) : 0
  const clock = `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{module.label}</DialogTitle>
          <DialogDescription>Balance due {money(due, order.currency)}</DialogDescription>
        </DialogHeader>

        {!paymentId ? (
          <div className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="co-amount">Towards the bill</FieldLabel>
              <MoneyInput
                id="co-amount"
                value={amount}
                onChange={setAmount}
                currency={order.currency}
              />
              <FieldDescription>Less than the balance for a split payment.</FieldDescription>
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
              {money((amount ?? 0) + (tip ?? 0), order.currency)} in USDC
            </p>
            <QrCode value={url} />
            <p className="text-center text-sm text-muted-foreground">
              Ask the customer to scan this with their wallet app (Coinbase Wallet, Base, MetaMask).
              No network fee for them.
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
            <Button variant="outline" onClick={cancel}>
              Cancel payment
            </Button>
          ) : (
            <Button onClick={onClose}>Close</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
