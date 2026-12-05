import type { TaxProfile } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import {
  DynamicFields,
  type DynamicValue,
  missingFields,
} from '@talajs/ui/components/dynamic-fields'
import { Input } from '@talajs/ui/components/input'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Building2, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import type { BusinessInvoices } from '../data'
import { Panel } from './panel'

/** The buyer's name and tax id, for the payment screen. */
export const buyerLabel = (p: TaxProfile) => `${p.tradeName ?? p.legalName} · ${p.taxId}`

/**
 * Pick the business a sale is invoiced to: search the saved ones by tax id or name, or add new
 * tax details with the adapter's fields.
 */
export function BuyerSheet({
  invoices,
  dataKey,
  onPick,
  onClose,
  onError,
}: {
  invoices: BusinessInvoices
  dataKey: string
  onPick: (profile: TaxProfile) => void
  onClose: () => void
  onError: (error: unknown) => void
}) {
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState<DynamicValue>({})
  const [busy, setBusy] = useState(false)
  const search = q.trim()
  const found = useQuery({
    queryKey: ['register', dataKey, 'tax-profiles', search],
    queryFn: () => invoices.search(search),
    enabled: search.length >= 2,
  })
  const missing = missingFields(invoices.form, value)

  const save = async () => {
    if (missing.length) return
    setBusy(true)
    try {
      onPick(await invoices.create(value))
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  if (adding) {
    return (
      <Panel
        onOpenChange={(open) => !open && onClose()}
        title={
          <span className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Back"
              onClick={() => setAdding(false)}
            >
              <ArrowLeft />
            </Button>
            New business
          </span>
        }
        footer={
          <Button
            size="touch"
            className="w-full"
            disabled={busy || missing.length > 0}
            onClick={save}
          >
            {missing.length ? `Fill in ${missing[0]}` : 'Save and use'}
          </Button>
        }
      >
        <DynamicFields fields={invoices.form} value={value} onChange={setValue} size="touch" />
      </Panel>
    )
  }

  return (
    <Panel
      onOpenChange={(open) => !open && onClose()}
      title="Business invoice"
      description="Search by tax id or name, or add the business."
      footer={
        <Button size="touch" variant="outline" className="w-full" onClick={() => setAdding(true)}>
          <Plus /> New business
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search businesses"
            className="h-12 pl-9 text-base"
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {search.length >= 2 && found.data?.length === 0 && (
          <p className="text-center text-sm text-muted-foreground">No business found.</p>
        )}
        <div className="flex flex-col gap-2">
          {found.data?.map((p) => (
            <Button
              key={p.id}
              variant="outline"
              size="touch"
              className="h-auto min-h-14 justify-start py-2 text-left"
              onClick={() => onPick(p)}
            >
              <Building2 />
              <span className="flex flex-col">
                <span className="font-medium">{p.tradeName ?? p.legalName}</span>
                <span className="text-xs text-muted-foreground">
                  {p.taxId}
                  {p.registration ? ` · ${p.registration}` : ''}
                </span>
              </span>
            </Button>
          ))}
        </div>
      </div>
    </Panel>
  )
}
