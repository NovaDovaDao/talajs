import type { Item, PaymentModule, Promotion, Tenant } from '@talajs/contracts'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { Textarea } from '@talajs/ui/components/textarea'
import { Gift, Pause, Pencil, Play, Plus } from 'lucide-react'
import { useState } from 'react'
import { ArchiveButton, ArchivedBadge } from '@/components/archive'
import { FormDialog } from '@/components/form-dialog'
import { MoneyInput } from '@/components/money-input'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { money } from '@/lib/format'
import { usePaymentModules } from '@/lib/payments'
import { useAction, useAll, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

interface VariantOption {
  id: string
  label: string
}

/** Every sellable variant: "Espresso", or "Latte · 12oz" when the item has several. */
function variantOptions(items: Item[]): VariantOption[] {
  return items
    .filter((i) => !i.archivedAt)
    .flatMap((i) =>
      i.variants
        .filter((v) => !v.archivedAt)
        .map((v) => ({
          id: v.id,
          label: i.variants.length > 1 ? `${i.name} · ${v.name}` : i.name,
        })),
    )
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** `YYYY-MM-DD` in local time ↔ the instant the day starts. Ends are inclusive days. */
const toDay = (iso: string | null, shift = 0) => {
  if (!iso) return ''
  const d = new Date(iso)
  d.setDate(d.getDate() + shift)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const fromDay = (day: string, shift = 0) => {
  if (!day) return null
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y ?? 0, (m ?? 1) - 1, (d ?? 1) + shift).toISOString()
}

function PromotionDialog({
  promotion,
  modules,
  variants,
  trigger,
}: {
  promotion?: Promotion
  modules: PaymentModule[]
  variants: VariantOption[]
  trigger: React.ReactNode
}) {
  const tenant = useTenant()
  const [name, setName] = useState('')
  const [provider, setProvider] = useState('')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [minimum, setMinimum] = useState<number | null>(null)
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')

  const module = modules.find((m) => m.provider === provider)
  const qty = Number(quantity)
  const valid =
    name.trim() !== '' &&
    module !== undefined &&
    variantId !== '' &&
    Number.isInteger(qty) &&
    qty >= 1 &&
    qty <= 10 &&
    (!from || !until || until >= from)

  const save = useAction(
    (_: void, { api, tenant }) => {
      const body = {
        name: name.trim(),
        conditions: [
          { kind: 'payment', method: module?.methods[0], provider },
          ...(minimum ? [{ kind: 'min_subtotal', minor: minimum }] : []),
        ],
        reward: { kind: 'free_item', variantId, quantity: qty },
        startsAt: fromDay(from),
        // The last day counts in full: the promotion ends when the next day starts.
        endsAt: fromDay(until, 1),
      }
      return promotion
        ? api.patch(tenant.path(`/promotions/${promotion.id}`), body)
        : api.post(tenant.path('/promotions'), body)
    },
    { success: promotion ? 'Promotion updated' : 'Promotion added' },
  )

  return (
    <FormDialog
      trigger={trigger}
      title={promotion ? 'Edit promotion' : 'New promotion'}
      description="A free item for customers who pay the whole bill a certain way. The register shows it before they pay."
      onOpen={() => {
        const payment = promotion?.conditions.find((c) => c.kind === 'payment')
        const min = promotion?.conditions.find((c) => c.kind === 'min_subtotal')
        setName(promotion?.name ?? '')
        setProvider(payment?.kind === 'payment' ? payment.provider : (modules[0]?.provider ?? ''))
        setVariantId(promotion?.reward.variantId ?? '')
        setQuantity(String(promotion?.reward.quantity ?? 1))
        setMinimum(min?.kind === 'min_subtotal' ? min.minor : null)
        setFrom(toDay(promotion?.startsAt ?? null))
        setUntil(toDay(promotion?.endsAt ?? null, -1))
      }}
      pending={save.isPending}
      disabled={!valid}
      onSubmit={async () =>
        await save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="promo-name">Name</FieldLabel>
        <Input
          id="promo-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Free espresso with USDC"
          maxLength={100}
        />
        <FieldDescription>Shown at the register and on receipts.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>When paid with</FieldLabel>
        <Select value={provider} onValueChange={setProvider}>
          <SelectTrigger>
            <SelectValue placeholder="Choose a payment module" />
          </SelectTrigger>
          <SelectContent>
            {modules.map((m) => (
              <SelectItem key={m.provider} value={m.provider}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>
          In full, in one payment. Split payments and other ways of paying don't get it.
        </FieldDescription>
      </Field>
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <Field>
          <FieldLabel>Free item</FieldLabel>
          <Select value={variantId} onValueChange={setVariantId}>
            <SelectTrigger>
              <SelectValue placeholder="Choose an item" />
            </SelectTrigger>
            <SelectContent>
              {variants.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="promo-qty">How many</FieldLabel>
          <Input
            id="promo-qty"
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </Field>
      </div>
      <FieldDescription>
        One already in the cart becomes free (extras like oat milk are still charged); otherwise
        it's added. Items that need a choice, like a size of shots, can't be given away.
      </FieldDescription>
      <Field>
        <FieldLabel htmlFor="promo-min">Minimum spend (optional)</FieldLabel>
        <MoneyInput
          id="promo-min"
          value={minimum}
          onChange={setMinimum}
          currency={tenant.currency}
          allowEmpty
        />
        <FieldDescription>
          On the rest of the order, before tax. The free item never counts towards it.
        </FieldDescription>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="promo-from">From (optional)</FieldLabel>
          <Input
            id="promo-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="promo-until">Until (optional)</FieldLabel>
          <Input
            id="promo-until"
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </Field>
      </div>
    </FormDialog>
  )
}

function describe(
  p: Promotion,
  modules: PaymentModule[],
  variants: VariantOption[],
  currency: string,
) {
  const payment = p.conditions.find((c) => c.kind === 'payment')
  const min = p.conditions.find((c) => c.kind === 'min_subtotal')
  const via =
    payment?.kind === 'payment'
      ? (modules.find((m) => m.provider === payment.provider)?.label ?? payment.provider)
      : '—'
  const item = variants.find((v) => v.id === p.reward.variantId)?.label ?? 'an item'
  return {
    reward: `${p.reward.quantity > 1 ? `${p.reward.quantity} × ` : ''}${item}`,
    when: `Paid in full with ${via}${min?.kind === 'min_subtotal' && min.minor > 0 ? `, ${money(min.minor, currency)}+` : ''}`,
  }
}

function dates(p: Promotion) {
  if (!p.startsAt && !p.endsAt) return 'Always'
  const day = (iso: string) => new Date(iso).toLocaleDateString()
  const last = p.endsAt ? toDay(p.endsAt, -1) : null
  if (p.startsAt && last)
    return `${day(p.startsAt)} – ${new Date(`${last}T12:00`).toLocaleDateString()}`
  if (p.startsAt) return `From ${day(p.startsAt)}`
  return `Until ${new Date(`${last}T12:00`).toLocaleDateString()}`
}

/** Owners: how much staff can take off without a manager, and the reasons they pick from. */
function DiscountSettings({ settings }: { settings: Tenant }) {
  const [limit, setLimit] = useState(String(settings.staffDiscountLimitBps / 100))
  const [reasons, setReasons] = useState(settings.discountReasons.join('\n'))
  const parsedLimit = Number(limit)
  const reasonList = reasons
    .split('\n')
    .map((r) => r.trim())
    .filter((r) => r !== '')
  const valid =
    limit.trim() !== '' &&
    Number.isFinite(parsedLimit) &&
    parsedLimit >= 0 &&
    parsedLimit <= 100 &&
    reasonList.length <= 20 &&
    reasonList.every((r) => r.length <= 60)
  const save = useAction(
    (_: void, { api, tenant }) =>
      api.patch(tenant.path(''), {
        staffDiscountLimitBps: Math.round(parsedLimit * 100),
        discountReasons: reasonList,
      }),
    { success: 'Settings saved' },
  )
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Discounts at the register</CardTitle>
        <CardDescription>
          Staff can take up to this much off an order or a line on their own. Above it, a manager
          enters their PIN to approve.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-start gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <Field className="w-44">
            <FieldLabel htmlFor="ds-limit">Staff limit (%)</FieldLabel>
            <Input
              id="ds-limit"
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
            <FieldDescription>0 means every discount needs a manager.</FieldDescription>
          </Field>
          <Field className="w-72">
            <FieldLabel htmlFor="ds-reasons">Reasons, one per line</FieldLabel>
            <Textarea
              id="ds-reasons"
              rows={5}
              value={reasons}
              onChange={(e) => setReasons(e.target.value)}
            />
            <FieldDescription>
              Up to 20, each up to 60 characters. Staff can also type their own.
            </FieldDescription>
          </Field>
          <Button type="submit" className="mt-6" disabled={!valid || save.isPending}>
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

export function Promotions() {
  const tenant = useTenant()
  const [showArchived, setShowArchived] = useState(false)
  const promotions = useAll<Promotion>('/promotions', { includeArchived: showArchived })
  const settings = useResource<Tenant>('')
  const items = useAll<Item>('/items')
  const modules = usePaymentModules()
  const canEdit = tenant.can('MANAGER')
  const variants = variantOptions(items.data ?? [])
  // Promotions are for payment modules the register shows first (USDC, …).
  const checkoutModules = (modules.data ?? []).filter((m) => m.status !== 'NOT_SET_UP')
  const toggle = useAction(
    ({ id, status }: { id: string; status: 'ACTIVE' | 'PAUSED' }, { api, tenant }) =>
      api.patch(tenant.path(`/promotions/${id}`), { status }),
    { success: 'Promotion updated' },
  )

  const dialog = (trigger: React.ReactNode, promotion?: Promotion) => (
    <PromotionDialog
      promotion={promotion}
      modules={checkoutModules}
      variants={variants}
      trigger={trigger}
    />
  )

  return (
    <>
      <PageHeader
        title="Promotions"
        description="Rewards for paying a certain way, applied at the register before the customer pays."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived
            </label>
            {canEdit &&
              dialog(
                <Button disabled={checkoutModules.length === 0}>
                  <Plus /> New promotion
                </Button>,
              )}
          </>
        }
      />
      <PageBody>
        {promotions.isPending ? (
          <Loading />
        ) : promotions.error ? (
          <ErrorState error={promotions.error} retry={() => promotions.refetch()} />
        ) : promotions.data.length === 0 ? (
          <EmptyState
            icon={<Gift />}
            title="No promotions"
            description={
              checkoutModules.length === 0
                ? 'Set up a payment module (such as USDC) in Payments first.'
                : 'For example, a free espresso with any order paid in USDC.'
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Reward</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {promotions.data.map((p) => {
                const d = describe(p, modules.data ?? [], variants, tenant.currency)
                return (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">
                      {p.name} {p.status === 'PAUSED' && <Badge variant="outline">Paused</Badge>}{' '}
                      <ArchivedBadge archivedAt={p.archivedAt} />
                    </TableCell>
                    <TableCell>{d.reward}</TableCell>
                    <TableCell className="text-muted-foreground">{d.when}</TableCell>
                    <TableCell className="text-muted-foreground">{dates(p)}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.redemptions}</TableCell>
                    <TableCell className="text-right">
                      {canEdit && (
                        <div className="flex justify-end gap-1">
                          {!p.archivedAt && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={toggle.isPending}
                              onClick={() =>
                                toggle.mutate({
                                  id: p.id,
                                  status: p.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE',
                                })
                              }
                            >
                              {p.status === 'ACTIVE' ? (
                                <>
                                  <Pause /> Pause
                                </>
                              ) : (
                                <>
                                  <Play /> Resume
                                </>
                              )}
                            </Button>
                          )}
                          {dialog(
                            <Button size="sm" variant="ghost">
                              <Pencil /> Edit
                            </Button>,
                            p,
                          )}
                          <ArchiveButton
                            path={`/promotions/${p.id}`}
                            archivedAt={p.archivedAt}
                            noun="Promotion"
                          />
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
        {tenant.role === 'OWNER' && settings.data && (
          <DiscountSettings key={settings.data.updatedAt} settings={settings.data} />
        )}
      </PageBody>
    </>
  )
}
