import type { PaymentModule } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, ExternalLink, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Confirm } from '@/components/confirm'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { usePaymentModules } from '@/lib/payments'
import { useAction } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const STATUS: Record<
  PaymentModule['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  READY: { label: 'Ready', variant: 'default' },
  NEEDS_FUNDS: { label: 'Needs funds', variant: 'destructive' },
  NOT_SET_UP: { label: 'Not set up', variant: 'outline' },
  DISABLED: { label: 'Off', variant: 'outline' },
}

function Address({ label, value, hint }: { label: string; value: unknown; hint?: string }) {
  if (typeof value !== 'string') return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <code className="truncate rounded bg-muted px-2 py-1 text-sm">{value}</code>
        <Button
          size="icon"
          variant="ghost"
          aria-label={`Copy ${label}`}
          onClick={() => navigator.clipboard?.writeText(value).then(() => toast.success('Copied'))}
        >
          <Copy />
        </Button>
      </div>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

function UsdcModule({ module }: { module: PaymentModule }) {
  const tenant = useTenant()
  const owner = tenant.role === 'OWNER'
  const client = useQueryClient()
  const d = module.details as Record<string, string | number | undefined>
  const [address, setAddress] = useState(
    typeof d.receivingAddress === 'string' ? d.receivingAddress : '',
  )
  const refresh = () =>
    client.invalidateQueries({ queryKey: ['t', tenant.tenantId, 'payment-modules'] })
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.put(tenant.path(`/payment-modules/${module.provider}`), {
        settings: { receivingAddress: address.trim() },
      }),
    { success: 'Saved', onSuccess: refresh },
  )
  const withdraw = useAction(
    (_: void, { api, tenant }) =>
      api.post<{ result: { sent: string } }>(
        tenant.path(`/payment-modules/${module.provider}/actions/withdraw`),
        { input: {} },
      ),
    { success: (r) => `Sent ${r.result.sent} USDC to your wallet`, onSuccess: refresh },
  )
  const disable = useAction(
    (_: void, { api, tenant }) => api.del(tenant.path(`/payment-modules/${module.provider}`)),
    { success: 'Turned off', onSuccess: refresh },
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {module.label}
          <Badge variant={STATUS[module.status].variant}>{STATUS[module.status].label}</Badge>
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto"
            aria-label="Refresh balances"
            onClick={refresh}
          >
            <RefreshCw />
          </Button>
        </CardTitle>
        <CardDescription>
          Customers pay with USDC from their own wallet by scanning a QR code at the register, with
          no network fee for them. Payments go straight to your wallet.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {module.message && (
          <p
            className={`text-sm ${module.status === 'READY' ? 'text-muted-foreground' : 'text-destructive'}`}
          >
            {module.message}
          </p>
        )}

        {owner ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate()
            }}
          >
            <Field className="min-w-72 flex-1">
              <FieldLabel htmlFor="usdc-receiving">Your wallet (receives payments)</FieldLabel>
              <Input
                id="usdc-receiving"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="0x…"
                spellCheck={false}
              />
              <FieldDescription>
                A wallet you control on {String(d.network ?? 'Base')}. Tala never holds its keys.
              </FieldDescription>
            </Field>
            <Button type="submit" disabled={save.isPending || !address.trim()}>
              {module.status === 'NOT_SET_UP' ? 'Set up' : 'Save'}
            </Button>
          </form>
        ) : (
          <Address label="Your wallet (receives payments)" value={d.receivingAddress} />
        )}

        {typeof d.operatorAddress === 'string' && (
          <div className="flex flex-col gap-3 rounded-md border p-4">
            <div>
              <p className="font-medium">Operator wallet</p>
              <p className="text-sm text-muted-foreground">
                Tala uses it to submit customers' payments (paying the network fee) and to send
                refunds. Keep only a little in it: ETH for fees, and some USDC for refunds.
              </p>
            </div>
            <Address
              label="Address"
              value={d.operatorAddress}
              hint={`Send ETH and USDC on ${String(d.network ?? 'Base')} here.`}
            />
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-md bg-muted/50 p-3">
                <p className="text-xs text-muted-foreground">For network fees</p>
                <p className="font-heading text-lg font-semibold">
                  {d.gasEth === undefined
                    ? '…'
                    : Number(d.gasEth).toLocaleString(undefined, { maximumFractionDigits: 6 })}{' '}
                  ETH
                </p>
              </div>
              <div className="rounded-md bg-muted/50 p-3">
                <p className="text-xs text-muted-foreground">For refunds</p>
                <p className="font-heading text-lg font-semibold">
                  {d.refundFloatUsdc === undefined ? '…' : Number(d.refundFloatUsdc).toFixed(2)}{' '}
                  USDC
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {typeof d.explorerUrl === 'string' && (
                <Button asChild variant="outline" size="sm">
                  <a href={d.explorerUrl} target="_blank" rel="noreferrer">
                    <ExternalLink /> View on explorer
                  </a>
                </Button>
              )}
              {owner && Number(d.refundFloatUsdc ?? 0) > 0 && (
                <Confirm
                  trigger={
                    <Button variant="outline" size="sm">
                      Withdraw refund USDC
                    </Button>
                  }
                  title={`Send ${d.refundFloatUsdc} USDC to your wallet?`}
                  description="Refunds will fail until you add USDC again."
                  confirmLabel="Withdraw"
                  onConfirm={() => withdraw.mutate()}
                />
              )}
              {owner && module.status !== 'DISABLED' && module.status !== 'NOT_SET_UP' && (
                <Confirm
                  trigger={
                    <Button variant="ghost" size="sm">
                      Turn off
                    </Button>
                  }
                  title="Turn off USDC payments?"
                  description="The register stops offering USDC. Refunds and withdrawals still work; set it up again any time."
                  confirmLabel="Turn off"
                  destructive
                  onConfirm={() => disable.mutate()}
                />
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function PaymentSettings() {
  const modules = usePaymentModules()
  return (
    <>
      <PageHeader title="Payments" description="Ways customers can pay, besides cash." />
      <PageBody className="max-w-3xl">
        {modules.isPending ? (
          <Loading />
        ) : modules.error ? (
          <ErrorState error={modules.error} retry={() => modules.refetch()} />
        ) : modules.data.length === 0 ? (
          <EmptyState
            title="Cash only"
            description="This deployment has no payment modules configured (see @talajs/usdc)."
          />
        ) : (
          modules.data.map((m) =>
            m.provider === 'usdc-base' ? (
              <UsdcModule key={m.provider} module={m} />
            ) : (
              <Card key={m.provider}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    {m.label}{' '}
                    <Badge variant={STATUS[m.status].variant}>{STATUS[m.status].label}</Badge>
                  </CardTitle>
                  {m.message && <CardDescription>{m.message}</CardDescription>}
                </CardHeader>
              </Card>
            ),
          )
        )}
      </PageBody>
    </>
  )
}
