import type { FiscalDocument, Order, TaxProfile } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import { Card, CardContent, CardHeader, CardTitle } from '@talajs/ui/components/card'
import { Field, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { QrCode } from '@talajs/ui/components/qr-code'
import { ToggleGroup, ToggleGroupItem } from '@talajs/ui/components/toggle-group'
import { Copy, FileCheck2, RefreshCw, Replace } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import { Confirm } from '@/components/confirm'
import { FormDialog } from '@/components/form-dialog'
import { DownloadButton, RecordResultDialog } from '@/components/manual-send'
import { MoneyInput } from '@/components/money-input'
import { canChange, replacedButValid, showsTest, whyNot } from '@/lib/fiscal-environment'
import { when } from '@/lib/format'
import { useAction, useAll, useList, useResource } from '@/lib/queries'
import { useFiscalAccount } from '@/lib/register-data'
import { useTenant } from '@/lib/session'
import { FISCAL_STATUS } from '@/routes/tax-documents'

/** Reissue: a business (by tax id or name) or a consumer invoice. */
function ReissueDialog({ doc, order }: { doc: FiscalDocument; order: Order }) {
  const [q, setQ] = useState('')
  const [buyer, setBuyer] = useState<string | null>(order.taxProfileId)
  const [note, setNote] = useState('')
  const found = useList<TaxProfile>(
    '/tax-profiles',
    q.trim().length >= 2 ? { q: q.trim() } : { limit: 10 },
  )
  const reissue = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path(`/fiscal-documents/${doc.id}/reissue`), {
        taxProfileId: buyer,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    { success: 'Reissued' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          <Replace /> Reissue
        </Button>
      }
      title="Reissue this document"
      description="A replacement is issued from the order as it is now and sent; then this one is invalidated, naming it."
      onOpen={() => {
        setQ('')
        setBuyer(order.taxProfileId)
        setNote('')
      }}
      pending={reissue.isPending}
      onSubmit={() =>
        reissue
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel>Invoice to</FieldLabel>
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={buyer === null} onChange={() => setBuyer(null)} /> A
            consumer
          </label>
          {found.items.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm">
              <input type="radio" checked={buyer === p.id} onChange={() => setBuyer(p.id)} />
              {p.tradeName ?? p.legalName} · {p.taxId}
            </label>
          ))}
        </div>
        <Input
          placeholder="Search businesses by tax id or name"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="fd-note">Why (optional)</FieldLabel>
        <Input
          id="fd-note"
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </FormDialog>
  )
}

/** The order's tax document: status, the authority's stamp, the QR code, and fixes. */
export function FiscalCard({ order }: { order: Order }) {
  const tenant = useTenant()
  const manager = tenant.can('MANAGER')
  const doc = order.fiscal
  const account = useFiscalAccount()
  const [showing, setShowing] = useState(false)
  const detail = useResource<{ document: unknown; response: unknown }>(
    showing && doc ? `/fiscal-documents/${doc.id}` : null,
  )
  const resend = useAction(
    (_: void, { api, tenant }) => api.post(tenant.path(`/fiscal-documents/${doc?.id}/resend`), {}),
    { success: 'Sent' },
  )
  const invalidate = useAction(
    (note: string, { api, tenant }) =>
      api.post(tenant.path(`/fiscal-documents/${doc?.id}/invalidate`), note ? { note } : {}),
    { success: 'Invalidated' },
  )
  // Every invoice is voided: the customer's link still works.
  if (!doc) {
    if (manager && order.status === 'COMPLETED') return <History order={order} />
    return order.documentPage ? (
      <Documents>
        <CustomerPage order={order} />
      </Documents>
    ) : null
  }
  const s = FISCAL_STATUS[doc.status]
  // Only in the document's own environment: the API refuses anything else.
  const changeable = manager && canChange(account, doc)
  const blocked = whyNot(account, doc)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileCheck2 className="size-4" /> {doc.label}
          <Badge variant={s.variant}>{s.label}</Badge>
          {showsTest(account, doc) && <Badge variant="outline">Test</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {(doc.receipt.length
            ? doc.receipt
            : [{ label: 'Number', value: doc.number ?? doc.externalId }]
          ).map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-muted-foreground">{l.label}</dt>
              <dd className="break-all">{l.value}</dd>
            </div>
          ))}
          {doc.receipt.length === 0 && (
            <>
              <dt className="text-muted-foreground">Issued</dt>
              <dd>{when(doc.issuedAt)}</dd>
            </>
          )}
        </dl>
        {doc.lastError && doc.status !== 'ACCEPTED' && (
          <p className="rounded-md bg-muted p-2 text-destructive">{doc.lastError}</p>
        )}
        {blocked && <p className="text-muted-foreground">{blocked}</p>}
        {doc.status === 'CONTINGENCY' && !blocked && (
          <p className="text-muted-foreground">
            The authority didn't answer. This document is valid to hand over; it's reported and sent
            automatically once the authority is back.
          </p>
        )}
        {doc.qrUrl && (
          <a href={doc.qrUrl} target="_blank" rel="noreferrer" className="self-center">
            <QrCode value={doc.qrUrl} size={120} />
          </a>
        )}
        {changeable && doc.status === 'MANUAL' && (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground">
              Signed, waiting to be sent by hand. Download it, send it to the tax authority, then
              record its result.
            </p>
            <div className="flex flex-wrap gap-2">
              <DownloadButton doc={doc} />
              <RecordResultDialog doc={doc} />
            </div>
          </div>
        )}
        {manager && (
          <div className="flex flex-wrap gap-2">
            {changeable && doc.status === 'REJECTED' && (
              <Button size="sm" disabled={resend.isPending} onClick={() => resend.mutate()}>
                <RefreshCw /> Send again
              </Button>
            )}
            {changeable && doc.status === 'ACCEPTED' && (
              <>
                <ReissueDialog doc={doc} order={order} />
                {doc.adjustable && <AdjustDialog doc={doc} currency={order.currency} />}
                <Confirm
                  trigger={
                    <Button size="sm" variant="ghost">
                      Invalidate
                    </Button>
                  }
                  title="Invalidate this document?"
                  description="For a sale that was undone (refunded in full). The authority marks it invalidated; this can't be reversed."
                  confirmLabel="Invalidate"
                  destructive
                  reason="Why"
                  onConfirm={(note) => invalidate.mutate(note)}
                />
              </>
            )}
            <Button size="sm" variant="ghost" onClick={() => setShowing((v) => !v)}>
              {showing ? 'Hide document' : 'Show document'}
            </Button>
          </div>
        )}
        {showing && detail.data && (
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
            {JSON.stringify(
              { document: detail.data.document, response: detail.data.response },
              null,
              2,
            )}
          </pre>
        )}
        <CustomerPage order={order} />
        {manager && <History order={order} bare />}
      </CardContent>
    </Card>
  )
}

/** For a replaced document without a confirmed invalidation: the order's card acts on the replacement. */
function InvalidateOriginal({ doc }: { doc: FiscalDocument }) {
  const invalidate = useAction(
    (note: string, { api, tenant }) =>
      api.post(tenant.path(`/fiscal-documents/${doc.id}/invalidate`), note ? { note } : {}),
    { success: 'Done' },
  )
  const name = doc.number ?? doc.externalId
  return (
    <Confirm
      trigger={
        <Button size="sm" variant="ghost" disabled={invalidate.isPending}>
          Invalidate
        </Button>
      }
      title={`Invalidate ${name}?`}
      description="It was replaced, but Tala has no confirmation that it was invalidated. The replacement stays as it is. This can't be reversed."
      confirmLabel="Invalidate"
      destructive
      reason="Why"
      onConfirm={(note) => invalidate.mutate(note)}
    />
  )
}

/** Every document and event for the order, oldest first: issued, rejected, replaced, invalidated. */
function History({ order, bare = false }: { order: Order; bare?: boolean }) {
  const account = useFiscalAccount()
  const docs = useAll<FiscalDocument>('/fiscal-documents', { orderId: order.id })
  const ids = (docs.data ?? []).map((d) => d.id)
  const events = useAll<FiscalDocument>(
    '/fiscal-documents',
    ids.length
      ? { relatedId: ids.join(',') }
      : { relatedId: '00000000-0000-0000-0000-000000000000' },
  )
  const all = [
    ...(docs.data ?? []),
    ...(events.data ?? []).filter((e) => !ids.includes(e.id)),
  ].sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))
  if (all.length === 0 || (bare && all.length < 2)) return null
  const list = (
    <ol className="flex flex-col gap-1 text-xs">
      {all.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-2">
          <span className="text-muted-foreground">{when(d.issuedAt)}</span>
          <span>{d.label}</span>
          <span className="font-mono">{d.number ?? ''}</span>
          <Badge variant={FISCAL_STATUS[d.status].variant}>{FISCAL_STATUS[d.status].label}</Badge>
          {showsTest(account, d) && <Badge variant="outline">Test</Badge>}
          {d.status === 'MANUAL' && canChange(account, d) && <RecordResultDialog doc={d} />}
          {canChange(account, d) && replacedButValid(d, order.fiscal, all) && (
            <InvalidateOriginal doc={d} />
          )}
          {d.lastError && d.status === 'REJECTED' && (
            <span className="basis-full text-destructive">{d.lastError}</span>
          )}
        </li>
      ))}
    </ol>
  )
  if (bare) {
    return (
      <div className="flex flex-col gap-1 border-t pt-3">
        <span className="font-medium">History</span>
        {list}
      </div>
    )
  }
  return (
    <Documents>
      {list}
      <CustomerPage order={order} />
    </Documents>
  )
}

/** The card of a sale without a current document. */
function Documents({ children }: { children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileCheck2 className="size-4" /> Tax documents
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">{children}</CardContent>
    </Card>
  )
}

/**
 * The page where the customer downloads the document: its code again, and for managers a new link
 * when the wrong person has the old one, or the first one of an older sale.
 */
function CustomerPage({ order }: { order: Order }) {
  const manager = useTenant().can('MANAGER')
  const page = order.documentPage
  const replace = useAction(
    (_: void, { api, tenant }) => api.post(tenant.path(`/orders/${order.id}/document-link`), {}),
    { success: page ? 'New link ready' : 'Link ready' },
  )
  if (!page && !manager) return null
  const button = (label: string, onClick?: () => void) => (
    <Button size="sm" variant="ghost" disabled={replace.isPending} onClick={onClick}>
      {label}
    </Button>
  )
  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-label="Customer's page">
      <span className="font-medium">Customer's page</span>
      <p className="text-muted-foreground">
        {page
          ? "The customer scans this code to download the document. It's also on the receipt."
          : 'This sale has no link yet. Create one for a customer who asks for the document.'}
      </p>
      {page && <QrCode value={page.url} size={144} label="Code of the customer's page" />}
      <div className="flex flex-wrap gap-2">
        {page && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              navigator.clipboard?.writeText(page.url).then(() => toast.success('Link copied'))
            }
          >
            <Copy /> Copy link
          </Button>
        )}
        {manager &&
          (page ? (
            <Confirm
              trigger={button('New link')}
              title="Make a new link?"
              description="The old link stops working, also on the customer's receipt. Give the customer the new one."
              confirmLabel="New link"
              destructive
              onConfirm={() => replace.mutate()}
            />
          ) : (
            button('Create link', () => replace.mutate())
          ))}
      </div>
    </section>
  )
}

/** A credit note (part refunded, a price lowered) or a debit note (a price raised). */
function AdjustDialog({ doc, currency }: { doc: FiscalDocument; currency: string }) {
  const [direction, setDirection] = useState<'credit' | 'debit'>('credit')
  const [amount, setAmount] = useState<number | null>(null)
  const [description, setDescription] = useState('')
  const adjust = useAction(
    (_: void, { api, tenant }) =>
      api.post(tenant.path(`/fiscal-documents/${doc.id}/adjust`), {
        direction,
        amountMinor: amount,
        description: description.trim(),
      }),
    { success: direction === 'credit' ? 'Credit note issued' : 'Debit note issued' },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          Credit or debit note
        </Button>
      }
      title="Adjust this document"
      description="A credit note lowers what was invoiced (part of the sale returned, a discount after the fact); a debit note raises it. Partial refunds get a credit note on their own."
      onOpen={() => {
        setDirection('credit')
        setAmount(null)
        setDescription('')
      }}
      pending={adjust.isPending}
      onSubmit={() =>
        !amount || !description.trim()
          ? Promise.resolve(false)
          : adjust
              .mutateAsync()
              .then(() => true)
              .catch(() => false)
      }
    >
      <ToggleGroup
        type="single"
        variant="outline"
        value={direction}
        onValueChange={(v) => v && setDirection(v as typeof direction)}
      >
        <ToggleGroupItem value="credit">Credit note</ToggleGroupItem>
        <ToggleGroupItem value="debit">Debit note</ToggleGroupItem>
      </ToggleGroup>
      <Field>
        <FieldLabel htmlFor="adj-amount">Amount, tax included</FieldLabel>
        <MoneyInput id="adj-amount" currency={currency} value={amount} onChange={setAmount} />
      </Field>
      <Field>
        <FieldLabel htmlFor="adj-why">What for</FieldLabel>
        <Input
          id="adj-why"
          maxLength={200}
          placeholder="Price correction"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
    </FormDialog>
  )
}
