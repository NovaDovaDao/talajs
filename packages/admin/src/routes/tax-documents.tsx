import type {
  FiscalAccount,
  FiscalDocument,
  FiscalField,
  PaymentType,
  Store,
  Terminal,
} from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import {
  DynamicFields,
  type DynamicValue,
  missingFields,
} from '@talajs/ui/components/dynamic-fields'
import { Input } from '@talajs/ui/components/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { Tabs, TabsList, TabsTrigger } from '@talajs/ui/components/tabs'
import { CheckCircle2, Download, FileCheck2, PlugZap, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Confirm } from '@/components/confirm'
import { FormDialog } from '@/components/form-dialog'
import { DownloadButton, RecordResultDialog, useDownload } from '@/components/manual-send'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading, LoadMore } from '@/components/states'
import { canChange, exportsText, savedText, showsTest, switchText } from '@/lib/fiscal-environment'
import { when } from '@/lib/format'
import { useAction, useAll, useList, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

export const FISCAL_STATUS: Record<
  FiscalDocument['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  PENDING: { label: 'Sending', variant: 'secondary' },
  ACCEPTED: { label: 'Accepted', variant: 'default' },
  REJECTED: { label: 'Rejected', variant: 'destructive' },
  CONTINGENCY: { label: 'Contingency', variant: 'outline' },
  MANUAL: { label: 'To send', variant: 'secondary' },
  VOIDED: { label: 'Invalidated', variant: 'outline' },
  CLOSED: { label: 'Closed', variant: 'outline' },
}

/** The account form, prefilled with the saved settings (never secrets). */
function AccountDialog({ account }: { account: FiscalAccount }) {
  const connected = account.status !== 'NOT_SET_UP'
  const initial = (): DynamicValue => ({ ...account.config, production: account.production })
  const [value, setValue] = useState<DynamicValue>(initial)
  const save = useAction(
    (_: void, { api, tenant }) => api.put<FiscalAccount>(tenant.path('/fiscal'), value),
    { success: (after) => savedText(account, after) },
  )
  const closing = switchText(account, value.production)
  const missing = missingFields(account.forms.account, value, !connected)
  return (
    <FormDialog
      trigger={
        <Button variant={connected ? 'outline' : 'default'}>
          <Settings2 /> {connected ? 'Edit' : 'Connect'}
        </Button>
      }
      title={account.label}
      description={
        connected
          ? 'Passwords and the certificate are kept encrypted and never shown. Leave them empty to keep the current ones.'
          : 'From then on, every completed sale gets a tax document.'
      }
      onOpen={() => setValue(initial())}
      pending={save.isPending}
      onSubmit={() => {
        if (missing.length) {
          toast.error(`Fill in ${missing[0]}`)
          return Promise.resolve(false)
        }
        return save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }}
    >
      <DynamicFields fields={account.forms.account} value={value} onChange={setValue} />
      {closing && (
        <p role="alert" className="rounded-md bg-muted p-3 text-sm" data-closing>
          {closing}
        </p>
      )}
    </FormDialog>
  )
}

/** Fiscal settings for one store, register or payment type. */
function SettingsDialog({
  title,
  fields,
  current,
  path,
}: {
  title: string
  fields: FiscalField[]
  current: Record<string, unknown>
  path: string
}) {
  const [value, setValue] = useState<DynamicValue>(current)
  const save = useAction(
    (_: void, { api, tenant }) => api.patch(tenant.path(path), { fiscal: value }),
    { success: 'Saved' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          Edit
        </Button>
      }
      title={title}
      onOpen={() => setValue(current)}
      pending={save.isPending}
      onSubmit={() =>
        save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <DynamicFields fields={fields} value={value} onChange={setValue} />
    </FormDialog>
  )
}

const summary = (fields: FiscalField[], value: Record<string, unknown>) =>
  fields
    .map((f) => value[f.key])
    .filter((v) => typeof v === 'string' && v)
    .join(' · ') || 'Not set'

function Settings({ account }: { account: FiscalAccount }) {
  const stores = useAll<Store>('/stores')
  const terminals = useAll<Terminal>('/terminals')
  const types = useAll<PaymentType>('/payment-types')
  const rows: {
    key: string
    kind: string
    name: string
    fields: FiscalField[]
    value: Record<string, unknown>
    path: string
  }[] = [
    ...(stores.data ?? []).map((s) => ({
      key: s.id,
      kind: 'Store',
      name: s.name,
      fields: account.forms.store,
      value: s.fiscal,
      path: `/stores/${s.id}`,
    })),
    ...(terminals.data ?? [])
      .filter((t) => !t.revokedAt)
      .map((t) => ({
        key: t.id,
        kind: 'Register',
        name: t.name,
        fields: account.forms.terminal,
        value: t.fiscal,
        path: `/terminals/${t.id}`,
      })),
    ...(types.data ?? []).map((p) => ({
      key: p.id,
      kind: 'Payment type',
      name: p.name,
      fields: account.forms.paymentType,
      value: p.fiscal,
      path: `/payment-types/${p.id}`,
    })),
  ].filter((r) => r.fields.length > 0)
  if (rows.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Codes</CardTitle>
        <CardDescription>
          What the tax authority knows your stores, registers and payment types by. Each store needs
          its codes before it can sell.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Where</TableHead>
              <TableHead>Codes</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell>
                  <span className="font-medium">{r.name}</span>
                  <span className="block text-xs text-muted-foreground">{r.kind}</span>
                </TableCell>
                <TableCell className="text-sm">{summary(r.fields, r.value)}</TableCell>
                <TableCell className="text-right">
                  {account.status === 'ACTIVE' && (
                    <SettingsDialog
                      title={`${r.name}: codes`}
                      fields={r.fields}
                      current={r.value}
                      path={r.path}
                    />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}

function Exports({ account }: { account: FiscalAccount }) {
  const download = useDownload()
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7))
  if (account.exports.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Exports</CardTitle>
        <CardDescription>
          For your tax returns: files to upload with the month's declaration, in the authority's
          format. Check them against your orders report before uploading. {exportsText(account)}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <Input
          type="month"
          className="w-44"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        />
        {account.exports.map((e) => (
          <Button
            key={e.id}
            variant="outline"
            onClick={() => void download(`/fiscal/exports/${e.id}`, { month })}
          >
            <Download /> {e.label}
          </Button>
        ))}
      </CardContent>
    </Card>
  )
}

function Documents({ account }: { account: FiscalAccount }) {
  const [status, setStatus] = useState<'ALL' | FiscalDocument['status']>(
    account.transmission === 'manual' ? 'MANUAL' : 'ALL',
  )
  const download = useDownload()
  const docs = useList<FiscalDocument>('/fiscal-documents', status === 'ALL' ? {} : { status })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Documents</CardTitle>
        <CardDescription>Newest first. Open one from its order.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Tabs value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <TabsList>
            <TabsTrigger value="ALL">All</TabsTrigger>
            <TabsTrigger value="MANUAL">To send</TabsTrigger>
            <TabsTrigger value="PENDING">Sending</TabsTrigger>
            <TabsTrigger value="CONTINGENCY">Contingency</TabsTrigger>
            <TabsTrigger value="REJECTED">Rejected</TabsTrigger>
          </TabsList>
        </Tabs>
        {status === 'MANUAL' && docs.items.some((d) => canChange(account, d)) && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => void download('/fiscal-documents/download')}>
              <Download /> Download all to send
            </Button>
            <span className="text-sm text-muted-foreground">
              Send each to the tax authority, then record its result.
            </span>
          </div>
        )}
        {docs.isPending ? (
          <Loading />
        ) : docs.error ? (
          <ErrorState error={docs.error} retry={() => docs.refetch()} />
        ) : docs.items.length === 0 ? (
          <EmptyState icon={<FileCheck2 />} title="No documents" />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Document</TableHead>
                  <TableHead>Number</TableHead>
                  <TableHead>Issued</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {docs.items.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell>
                      {d.orderId ? (
                        <Link className="underline" to={`../orders/${d.orderId}`} relative="path">
                          {d.label}
                        </Link>
                      ) : (
                        d.label
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{d.number ?? d.externalId}</TableCell>
                    <TableCell className="text-sm">{when(d.issuedAt)}</TableCell>
                    <TableCell>
                      <span className="inline-flex flex-wrap gap-1">
                        <Badge variant={FISCAL_STATUS[d.status].variant}>
                          {FISCAL_STATUS[d.status].label}
                        </Badge>
                        {showsTest(account, d) && <Badge variant="outline">Test</Badge>}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {d.status === 'MANUAL' && canChange(account, d) && (
                        <span className="inline-flex gap-2">
                          <DownloadButton doc={d} />
                          <RecordResultDialog doc={d} />
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <LoadMore {...docs} />
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** Automatic or manual sending; in the test environment, progress and a simulated outage. */
function Sending({ account }: { account: FiscalAccount }) {
  const owner = useTenant().role === 'OWNER'
  const save = useAction(
    (transmission: 'automatic' | 'manual', { api, tenant }) =>
      api.put(tenant.path('/fiscal'), {
        // Without `production`: the account keeps the environment it's in, whatever this page shows.
        ...account.config,
        transmission,
      }),
    { success: 'Saved' },
  )
  const outage = useAction(
    (minutes: number, { api, tenant }) => api.post(tenant.path('/fiscal/outage'), { minutes }),
    { success: (r) => ((r as FiscalAccount).outageUntil ? 'Outage started' : 'Outage over') },
  )
  const sweep = useAction((_: void, { api, tenant }) => api.post(tenant.path('/fiscal/sweep')), {
    success: 'Sent what was due',
  })
  const ready =
    account.testProgress.length > 0 && account.testProgress.every((p) => p.accepted >= p.required)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sending</CardTitle>
        <CardDescription>
          {account.transmission === 'manual'
            ? `Manual: documents are signed and wait for you to send them to the tax authority and record the result.${account.manualCount ? ` ${account.manualCount} to send.` : ''}`
            : 'Automatic: documents are sent as sales complete.'}
        </CardDescription>
        {owner && (
          <CardAction>
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(account.transmission === 'manual' ? 'automatic' : 'manual')
              }
            >
              {account.transmission === 'manual' ? 'Send automatically' : 'Send by hand'}
            </Button>
          </CardAction>
        )}
      </CardHeader>
      {!account.production && (
        <CardContent className="flex flex-col gap-4">
          {account.testProgress.length > 0 && (
            <div className="flex flex-col gap-2" data-progress>
              <span className="text-sm font-medium">
                Test stage {ready && <Badge>Ready to request production</Badge>}
              </span>
              {account.testProgress.map((p) => (
                <div
                  key={p.kind}
                  className="grid grid-cols-[1fr_auto] items-center gap-x-3 text-sm"
                >
                  <span>{p.label}</span>
                  <span className="tabular-nums">
                    {Math.min(p.accepted, p.required)} / {p.required}
                  </span>
                  <div className="col-span-2 h-2 overflow-hidden rounded bg-muted">
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${Math.min(100, (p.accepted / p.required) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {account.outageUntil ? (
              <>
                <Badge variant="destructive">
                  Simulated outage until {new Date(account.outageUntil).toLocaleTimeString()}
                </Badge>
                <Button size="sm" variant="outline" onClick={() => outage.mutate(0)}>
                  End outage
                </Button>
              </>
            ) : (
              <>
                <span className="text-muted-foreground">
                  To practise contingency, treat the authority as down for
                </span>
                {[15, 30, 60].map((m) => (
                  <Button key={m} size="sm" variant="outline" onClick={() => outage.mutate(m)}>
                    {m} min
                  </Button>
                ))}
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={sweep.isPending}
              onClick={() => sweep.mutate()}
            >
              Send what's due now
            </Button>
          </div>
        </CardContent>
      )}
    </Card>
  )
}

export function TaxDocuments() {
  const tenant = useTenant()
  const owner = tenant.role === 'OWNER'
  const account = useResource<FiscalAccount>('/fiscal')
  const check = useAction((_: void, { api, tenant }) =>
    api.post<{ ok: boolean; message: string | null }>(tenant.path('/fiscal/check')),
  )
  const off = useAction((_: void, { api, tenant }) => api.del(tenant.path('/fiscal')), {
    success: 'Turned off',
  })

  if (account.isPending) return <Loading />
  if (account.error) return <ErrorState error={account.error} retry={() => account.refetch()} />
  const a = account.data
  const status =
    a.status === 'ACTIVE'
      ? {
          label: a.production ? 'Production' : 'Test environment',
          variant: a.production ? 'default' : 'secondary',
        }
      : { label: a.status === 'DISABLED' ? 'Off' : 'Not set up', variant: 'outline' }
  return (
    <>
      <PageHeader
        title="Tax documents"
        description="Electronic invoices from your tax authority: every completed sale gets one, sent in the background."
      />
      <PageBody>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {a.label}
              <Badge variant={status.variant as 'default'}>{status.label}</Badge>
            </CardTitle>
            <CardDescription>
              {a.status === 'NOT_SET_UP'
                ? 'Connect your account to start issuing documents.'
                : `Issues ${a.kinds.map((k) => k.name).join(', ')}.`}
            </CardDescription>
            {owner && (
              <CardAction className="flex gap-2">
                {a.status !== 'NOT_SET_UP' && (
                  <Button
                    variant="outline"
                    disabled={check.isPending}
                    onClick={() =>
                      check.mutate(undefined, {
                        onSuccess: (r) =>
                          r.ok ? toast.success('Connected') : toast.error(r.message ?? 'Failed'),
                      })
                    }
                  >
                    {check.isSuccess && check.data.ok ? <CheckCircle2 /> : <PlugZap />} Check
                    connection
                  </Button>
                )}
                <AccountDialog account={a} />
                {a.status === 'ACTIVE' && (
                  <Confirm
                    trigger={<Button variant="ghost">Turn off</Button>}
                    title="Stop issuing tax documents?"
                    description="New sales won't get one. Documents already issued are still sent."
                    confirmLabel="Turn off"
                    destructive
                    onConfirm={() => off.mutate()}
                  />
                )}
              </CardAction>
            )}
          </CardHeader>
        </Card>
        {a.status !== 'NOT_SET_UP' && (
          <>
            <Sending account={a} />
            <Settings account={a} />
            <Documents account={a} />
            <Exports account={a} />
          </>
        )}
      </PageBody>
    </>
  )
}
