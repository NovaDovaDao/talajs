import type { PaymentModule, PaymentType } from '@talajs/contracts'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import { Switch } from '@talajs/ui/components/switch'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, ExternalLink, Pencil, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { ArchiveButton, ArchivedBadge } from '@/components/archive'
import { Confirm } from '@/components/confirm'
import { FormDialog } from '@/components/form-dialog'
import { PageBody, PageHeader } from '@/components/page'
import { ErrorState, Loading } from '@/components/states'
import { usePaymentModules } from '@/lib/payments'
import { useAction, useAll } from '@/lib/queries'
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

/** Wompi (El Salvador): the business's own App ID and API Secret, from the Wompi panel. */
function WompiModule({ module }: { module: PaymentModule }) {
  const tenant = useTenant()
  const owner = tenant.role === 'OWNER'
  const client = useQueryClient()
  const d = module.details as Record<string, string | undefined>
  const [appId, setAppId] = useState(d.appId ?? '')
  const [apiSecret, setApiSecret] = useState('')
  const set = module.status !== 'NOT_SET_UP'
  const refresh = () =>
    client.invalidateQueries({ queryKey: ['t', tenant.tenantId, 'payment-modules'] })
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.put(tenant.path(`/payment-modules/${module.provider}`), {
        settings: {
          appId: appId.trim(),
          ...(apiSecret.trim() ? { apiSecret: apiSecret.trim() } : {}),
        },
      }),
    {
      success: 'Connected to Wompi',
      onSuccess: () => {
        setApiSecret('')
        void refresh()
      },
    },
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
          {d.mode && d.mode !== 'production' && <Badge variant="outline">{d.mode}</Badge>}
        </CardTitle>
        <CardDescription>
          Card payments on a Wompi payment link: the register shows a QR code, and the customer pays
          by card on Wompi's page. Tala sees the payment through Wompi's notifications. Refunds are
          made in the Wompi panel; record them in Tala too.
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
        {d.business && (
          <p className="text-sm">
            Business at Wompi: <span className="font-medium">{d.business}</span>
          </p>
        )}
        {owner ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate()
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="wompi-app">App ID</FieldLabel>
                <Input
                  id="wompi-app"
                  value={appId}
                  autoComplete="off"
                  onChange={(e) => setAppId(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="wompi-secret">API Secret</FieldLabel>
                <Input
                  id="wompi-secret"
                  type="password"
                  autoComplete="off"
                  value={apiSecret}
                  placeholder={set ? 'Saved. Enter a new one to replace it' : ''}
                  onChange={(e) => setApiSecret(e.target.value)}
                />
              </Field>
            </div>
            <FieldDescription>
              In the Wompi panel, open your business: the App ID and API Secret are under its API
              details. The secret is stored encrypted and never shown again.
            </FieldDescription>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={save.isPending || !appId.trim() || (!set && !apiSecret.trim())}
              >
                {set ? 'Save' : 'Connect'}
              </Button>
              {set && module.status !== 'DISABLED' && (
                <Confirm
                  trigger={
                    <Button type="button" variant="ghost">
                      Turn off
                    </Button>
                  }
                  title="Turn off Wompi?"
                  description="The register stops offering Wompi. Payments already made aren't affected; connect it again any time."
                  confirmLabel="Turn off"
                  destructive
                  onConfirm={() => disable.mutate()}
                />
              )}
            </div>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">Only owners can change payment settings.</p>
        )}
      </CardContent>
    </Card>
  )
}

const KIND: Record<PaymentType['method'], string> = {
  CARD: 'Card',
  CRYPTO: 'Crypto',
  OTHER: 'Other',
}

/** The business's own ways of taking money outside Tala, offered at the register after Cash. */
function PaymentTypes() {
  const tenant = useTenant()
  const owner = tenant.role === 'OWNER'
  const types = useAll<PaymentType>('/payment-types', { includeArchived: true })
  const [name, setName] = useState('')
  // "Card" usually exists already; new entries are more often transfers or vouchers.
  const [method, setMethod] = useState<PaymentType['method']>('OTHER')
  const [requireReference, setRequireReference] = useState(false)
  const create = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path('/payment-types'), { name: name.trim(), method, requireReference }),
    { success: 'Added' },
  )
  const update = useAction(
    (v: { id: string; body: Partial<PaymentType> }, { api, tenant }) =>
      api.patch(tenant.path(`/payment-types/${v.id}`), v.body),
    { success: 'Saved' },
  )
  const sorted = [...(types.data ?? [])].sort(
    (a, b) =>
      Number(!!a.archivedAt) - Number(!!b.archivedAt) ||
      a.position - b.position ||
      a.name.localeCompare(b.name),
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>At the register</CardTitle>
        <CardDescription>
          Cash, then these: the ways you take money outside Tala, such as your own card terminal or
          a bank transfer. The cashier picks one when charging, and reports show each separately.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {types.isPending ? (
          <Loading rows={2} />
        ) : types.error ? (
          <ErrorState error={types.error} retry={() => types.refetch()} />
        ) : (
          <ul className="flex flex-col divide-y rounded-md border">
            {sorted.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {t.name} <ArchivedBadge archivedAt={t.archivedAt} />
                  </div>
                  <div className="text-xs text-muted-foreground">{KIND[t.method]}</div>
                </div>
                {owner && !t.archivedAt && (
                  <>
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={t.requireReference}
                        onCheckedChange={(v) =>
                          update.mutate({ id: t.id, body: { requireReference: v } })
                        }
                      />
                      Reference required
                    </label>
                    <RenameType type={t} />
                  </>
                )}
                {owner && (
                  <ArchiveButton
                    path={`/payment-types/${t.id}`}
                    archivedAt={t.archivedAt}
                    noun={t.name}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {owner ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              create.mutate(undefined, {
                onSuccess: () => {
                  setName('')
                  setRequireReference(false)
                },
              })
            }}
          >
            <Field className="w-56">
              <FieldLabel htmlFor="pt-name">Add a way to pay</FieldLabel>
              <Input
                id="pt-name"
                value={name}
                maxLength={60}
                placeholder="Bank transfer"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field className="w-36">
              <FieldLabel>Kind</FieldLabel>
              <Select value={method} onValueChange={(v) => setMethod(v as PaymentType['method'])}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="CARD">Card</SelectItem>
                  <SelectItem value="OTHER">Other</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <label className="flex h-8 items-center gap-2 text-sm">
              <Switch checked={requireReference} onCheckedChange={setRequireReference} />
              Reference required
            </label>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              Add
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">Only owners can change these.</p>
        )}
      </CardContent>
    </Card>
  )
}

function RenameType({ type }: { type: PaymentType }) {
  const [name, setName] = useState(type.name)
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.patch(tenant.path(`/payment-types/${type.id}`), { name: name.trim() }),
    { success: 'Renamed' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="ghost">
          <Pencil /> Rename
        </Button>
      }
      title={`Rename ${type.name}`}
      description="Past payments show the new name too."
      onOpen={() => setName(type.name)}
      pending={save.isPending}
      disabled={!name.trim()}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor={`pt-rename-${type.id}`}>Name</FieldLabel>
        <Input
          id={`pt-rename-${type.id}`}
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </FormDialog>
  )
}

export function PaymentSettings() {
  const modules = usePaymentModules()
  return (
    <>
      <PageHeader
        title="Payments"
        description="How customers can pay: at the register, and through payment modules."
      />
      <PageBody className="max-w-3xl">
        <PaymentTypes />
        {modules.isPending ? (
          <Loading />
        ) : modules.error ? (
          <ErrorState error={modules.error} retry={() => modules.refetch()} />
        ) : modules.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No payment modules (QR payments such as Wompi or USDC) are configured in this
            deployment.
          </p>
        ) : (
          modules.data.map((m) =>
            m.provider === 'usdc-base' ? (
              <UsdcModule key={m.provider} module={m} />
            ) : m.provider === 'wompi' ? (
              <WompiModule key={m.provider} module={m} />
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
