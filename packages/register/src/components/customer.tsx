import type { Customer } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Plus, Search, UserRound } from 'lucide-react'
import { useId, useState } from 'react'
import type { RegisterCustomers } from '../data'
import { Panel } from './panel'

/** How to show a customer: their name, or their phone or email. */
export const customerLabel = (c: {
  name: string | null
  phone: string | null
  email: string | null
}) => c.name ?? c.phone ?? c.email ?? 'Customer'

/** Find the customer for a sale by name, phone or email, or add them. */
export function CustomerSheet({
  customers,
  dataKey,
  onPick,
  onClose,
  onError,
}: {
  customers: RegisterCustomers
  dataKey: string
  onPick: (customer: Customer) => void
  onClose: () => void
  onError: (error: unknown) => void
}) {
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const ids = { name: useId(), phone: useId(), email: useId() }
  const search = q.trim()
  const found = useQuery({
    queryKey: ['register', dataKey, 'customers', search],
    queryFn: () => customers.search(search),
    enabled: search.length >= 2,
  })
  const filled = !!(name.trim() || phone.trim() || email.trim())

  const startAdding = () => {
    // What was typed in the search goes where it fits.
    if (/^[+\d][\d\s()-]*$/.test(search)) setPhone(search)
    else if (search.includes('@')) setEmail(search)
    else setName(search)
    setAdding(true)
  }

  const save = async () => {
    if (!filled) return
    setBusy(true)
    try {
      onPick(
        await customers.create({
          name: name.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
        }),
      )
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  if (adding) {
    const field = (
      id: string,
      label: string,
      value: string,
      set: (v: string) => void,
      type = 'text',
    ) => (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <Input
          id={id}
          type={type}
          className="h-12 text-base"
          autoComplete="off"
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </div>
    )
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
            New customer
          </span>
        }
        description="A name, a phone number or an email address is enough."
        footer={
          <Button size="touch" className="w-full" disabled={busy || !filled} onClick={save}>
            Save and add to the order
          </Button>
        }
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          {field(ids.name, 'Name', name, setName)}
          {field(ids.phone, 'Phone', phone, setPhone, 'tel')}
          {field(ids.email, 'Email', email, setEmail, 'email')}
          <button type="submit" hidden />
        </form>
      </Panel>
    )
  }

  return (
    <Panel
      onOpenChange={(open) => !open && onClose()}
      title="Customer"
      description="Search by name, phone or email, or add them."
      footer={
        <Button size="touch" variant="outline" className="w-full" onClick={startAdding}>
          <Plus /> New customer
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search customers"
            className="h-12 pl-9 text-base"
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {search.length >= 2 && found.data?.length === 0 && (
          <p className="text-center text-sm text-muted-foreground">No customer found.</p>
        )}
        <div className="flex flex-col gap-2">
          {found.data?.map((c) => (
            <Button
              key={c.id}
              variant="outline"
              size="touch"
              className="h-auto min-h-14 justify-start py-2 text-left"
              onClick={() => onPick(c)}
            >
              <UserRound />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{customerLabel(c)}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[c.name ? c.phone : null, c.name || c.phone ? c.email : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {c.loyaltyPoints !== 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {c.loyaltyPoints} pts
                </span>
              )}
            </Button>
          ))}
        </div>
      </div>
    </Panel>
  )
}
