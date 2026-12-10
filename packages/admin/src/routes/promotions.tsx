import type {
  Category,
  Item,
  PaymentModule,
  Promotion,
  PromotionReward,
  PromotionTarget,
  Tenant,
} from '@talajs/contracts'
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
import { ToggleGroup, ToggleGroupItem } from '@talajs/ui/components/toggle-group'
import { Gift, Pause, Pencil, Play, Plus } from 'lucide-react'
import { useState } from 'react'
import { ArchiveButton, ArchivedBadge } from '@/components/archive'
import { FormDialog } from '@/components/form-dialog'
import { MoneyInput } from '@/components/money-input'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { money } from '@/lib/format'
import { usePaymentModules } from '@/lib/payments'
import { ANY, DAYS, scheduleLabel } from '@/lib/promotions'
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

/** What a reward or condition is about, as one select value: `item:<id>`, `category:<id>`, … */
interface TargetOption {
  value: string
  label: string
}

function targetOptions(items: Item[], categories: Category[]): TargetOption[] {
  return [
    ...items
      .filter((i) => !i.archivedAt)
      .map((i) => ({ value: `item:${i.id}`, label: i.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    ...categories
      .filter((c) => !c.archivedAt)
      .map((c) => ({ value: `category:${c.id}`, label: `Everything in ${c.name}` }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ]
}

/** A select value for a target; `keep` when it was set up with more than one thing (API). */
const targetKey = (t: PromotionTarget): string => {
  const all = [
    ...(t.itemIds ?? []).map((id) => `item:${id}`),
    ...(t.categoryIds ?? []).map((id) => `category:${id}`),
    ...(t.variantIds ?? []).map((id) => `variant:${id}`),
  ]
  return all.length === 1 ? (all[0] ?? 'keep') : 'keep'
}
const fromKey = (key: string, original: PromotionTarget | null): PromotionTarget | null => {
  if (key === 'keep') return original
  const [kind, id] = key.split(':')
  if (!id) return null
  if (kind === 'item') return { itemIds: [id] }
  if (kind === 'category') return { categoryIds: [id] }
  if (kind === 'variant') return { variantIds: [id] }
  return null
}

type RewardKind = PromotionReward['kind']

function PromotionDialog({
  promotion,
  modules,
  variants,
  targets,
  trigger,
}: {
  promotion?: Promotion
  modules: PaymentModule[]
  variants: VariantOption[]
  targets: TargetOption[]
  trigger: React.ReactNode
}) {
  const tenant = useTenant()
  const [name, setName] = useState('')
  const [how, setHow] = useState<'AUTOMATIC' | 'CODE'>('AUTOMATIC')
  const [code, setCode] = useState('')
  const [uses, setUses] = useState('')
  const [provider, setProvider] = useState('')
  const [rewardKind, setRewardKind] = useState<RewardKind>('free_item')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [percent, setPercent] = useState('10')
  const [amount, setAmount] = useState<number | null>(null)
  const [on, setOn] = useState('order')
  const [minimum, setMinimum] = useState<number | null>(null)
  const [needs, setNeeds] = useState('')
  const [needsQty, setNeedsQty] = useState('1')
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')
  const [timed, setTimed] = useState(false)
  const [days, setDays] = useState<string[]>([])
  const [startTime, setStartTime] = useState('15:00')
  const [endTime, setEndTime] = useState('17:00')

  const originalOn =
    promotion?.reward.kind === 'percent_off' && promotion.reward.target !== 'order'
      ? promotion.reward.target
      : null
  const originalContains = promotion?.conditions.find((c) => c.kind === 'contains')
  const module = provider === ANY ? undefined : modules.find((m) => m.provider === provider)
  const qty = Number(quantity)
  const pct = Number(percent)
  const maxUses = uses.trim() === '' ? null : Number(uses)
  const nQty = Number(needsQty)
  const rewardOk =
    rewardKind === 'free_item'
      ? variantId !== '' && Number.isInteger(qty) && qty >= 1 && qty <= 10
      : rewardKind === 'percent_off'
        ? pct > 0 && pct <= 100
        : amount !== null && amount > 0
  const valid =
    name.trim() !== '' &&
    (how === 'AUTOMATIC'
      ? provider === ANY || module !== undefined
      : /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/.test(code.trim())) &&
    (!timed || (startTime !== '' && endTime !== '' && startTime !== endTime)) &&
    (maxUses === null || (Number.isInteger(maxUses) && maxUses >= 1)) &&
    rewardOk &&
    (needs === '' || (Number.isInteger(nQty) && nQty >= 1 && nQty <= 99)) &&
    (!from || !until || until >= from)

  const reward = (): PromotionReward | null => {
    if (rewardKind === 'free_item') return { kind: 'free_item', variantId, quantity: qty }
    if (rewardKind === 'amount_off')
      return { kind: 'amount_off', minor: amount ?? 0, target: 'order' }
    const target = on === 'order' ? 'order' : fromKey(on, originalOn)
    return target ? { kind: 'percent_off', bps: Math.round(pct * 100), target } : null
  }

  const save = useAction(
    (_: void, { api, tenant }) => {
      const containsTarget = needs
        ? fromKey(needs, originalContains?.kind === 'contains' ? originalContains.target : null)
        : null
      const body = {
        name: name.trim(),
        ...(promotion ? {} : { trigger: how }),
        ...(how === 'CODE' ? { code: code.trim() } : {}),
        maxRedemptions: maxUses,
        conditions: [
          ...(how === 'AUTOMATIC' && module
            ? [{ kind: 'payment', method: module.methods[0], provider }]
            : []),
          ...(timed
            ? [
                {
                  kind: 'schedule',
                  ...(days.length > 0 && days.length < 7 ? { days: days.map(Number) } : {}),
                  from: startTime,
                  to: endTime,
                },
              ]
            : []),
          ...(minimum ? [{ kind: 'min_subtotal', minor: minimum }] : []),
          ...(containsTarget ? [{ kind: 'contains', target: containsTarget, quantity: nQty }] : []),
        ],
        reward: reward(),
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

  const targetSelect = (
    id: string,
    value: string,
    onChange: (v: string) => void,
    first: TargetOption | null,
  ) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}>
        <SelectValue placeholder="Choose" />
      </SelectTrigger>
      <SelectContent>
        {first && <SelectItem value={first.value}>{first.label}</SelectItem>}
        {value === 'keep' && <SelectItem value="keep">As set up (several items)</SelectItem>}
        {targets.map((t) => (
          <SelectItem key={t.value} value={t.value}>
            {t.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <FormDialog
      trigger={trigger}
      title={promotion ? 'Edit promotion' : 'New promotion'}
      description="A reward that applies by itself (optionally only at certain times, or when paid a certain way), or with a promo code entered at the register."
      onOpen={() => {
        const payment = promotion?.conditions.find((c) => c.kind === 'payment')
        const schedule = promotion?.conditions.find((c) => c.kind === 'schedule')
        setTimed(schedule?.kind === 'schedule')
        setDays(schedule?.kind === 'schedule' ? (schedule.days ?? []).map(String) : [])
        setStartTime(schedule?.kind === 'schedule' ? schedule.from : '15:00')
        setEndTime(schedule?.kind === 'schedule' ? schedule.to : '17:00')
        const min = promotion?.conditions.find((c) => c.kind === 'min_subtotal')
        const r = promotion?.reward
        setName(promotion?.name ?? '')
        setHow(promotion?.trigger ?? 'AUTOMATIC')
        setCode(promotion?.code ?? '')
        setUses(promotion?.maxRedemptions ? String(promotion.maxRedemptions) : '')
        setProvider(payment?.kind === 'payment' ? payment.provider : ANY)
        setRewardKind(r?.kind ?? 'free_item')
        setVariantId(r?.kind === 'free_item' ? r.variantId : '')
        setQuantity(String(r?.kind === 'free_item' ? r.quantity : 1))
        setPercent(r?.kind === 'percent_off' ? String(r.bps / 100) : '10')
        setAmount(r?.kind === 'amount_off' ? r.minor : null)
        setOn(r?.kind === 'percent_off' && r.target !== 'order' ? targetKey(r.target) : 'order')
        setMinimum(min?.kind === 'min_subtotal' ? min.minor : null)
        setNeeds(originalContains?.kind === 'contains' ? targetKey(originalContains.target) : '')
        setNeedsQty(String(originalContains?.kind === 'contains' ? originalContains.quantity : 1))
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
          placeholder={how === 'CODE' ? '10% off for new customers' : '10% off pastries'}
          maxLength={100}
        />
        <FieldDescription>Shown at the register and on receipts.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="promo-how">Applies</FieldLabel>
        <Select
          value={how}
          onValueChange={(v) => setHow(v as 'AUTOMATIC' | 'CODE')}
          disabled={promotion !== undefined}
        >
          <SelectTrigger id="promo-how">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="AUTOMATIC">By itself</SelectItem>
            <SelectItem value="CODE">With a promo code</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {how === 'AUTOMATIC' ? (
        <Field>
          <FieldLabel htmlFor="promo-paid">When paid with</FieldLabel>
          <Select value={provider} onValueChange={setProvider}>
            <SelectTrigger id="promo-paid">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Any way of paying</SelectItem>
              {modules.map((m) => (
                <SelectItem key={m.provider} value={m.provider}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            {provider === ANY
              ? 'Worked out as the order is built, on the register and in the admin.'
              : "In full, in one payment. Split payments and other ways of paying don't get it."}
          </FieldDescription>
        </Field>
      ) : (
        <Field>
          <FieldLabel htmlFor="promo-code">Code</FieldLabel>
          <Input
            id="promo-code"
            className="uppercase"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="WELCOME10"
            maxLength={32}
          />
          <FieldDescription>Letters, digits and dashes; case doesn't matter.</FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="promo-uses">Uses (optional)</FieldLabel>
        <Input
          id="promo-uses"
          inputMode="numeric"
          className="w-32"
          value={uses}
          onChange={(e) => setUses(e.target.value)}
          placeholder="No limit"
        />
        <FieldDescription>
          Counts completed orders, and open ones worked on in the last day. A voided order, or one
          refunded in full, gives its use back.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="promo-reward">Reward</FieldLabel>
        <Select value={rewardKind} onValueChange={(v) => setRewardKind(v as RewardKind)}>
          <SelectTrigger id="promo-reward">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="free_item">A free item</SelectItem>
            <SelectItem value="percent_off">A percentage off</SelectItem>
            <SelectItem value="amount_off">An amount off the order</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {rewardKind === 'free_item' && (
        <>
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
        </>
      )}
      {rewardKind === 'percent_off' && (
        <div className="grid grid-cols-[6rem_1fr] gap-3">
          <Field>
            <FieldLabel htmlFor="promo-pct">Percent</FieldLabel>
            <Input
              id="promo-pct"
              type="number"
              min={1}
              max={100}
              step="0.01"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="promo-on">Off</FieldLabel>
            {targetSelect('promo-on', on, setOn, { value: 'order', label: 'The whole order' })}
          </Field>
        </div>
      )}
      {rewardKind === 'amount_off' && (
        <Field>
          <FieldLabel htmlFor="promo-amount">Amount</FieldLabel>
          <MoneyInput
            id="promo-amount"
            value={amount}
            onChange={setAmount}
            currency={tenant.currency}
          />
          <FieldDescription>Never more than the order.</FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="promo-min">Minimum spend (optional)</FieldLabel>
        <MoneyInput
          id="promo-min"
          value={minimum}
          onChange={setMinimum}
          currency={tenant.currency}
          allowEmpty
        />
        <FieldDescription>Before tax. A free item never counts towards it.</FieldDescription>
      </Field>
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <Field>
          <FieldLabel htmlFor="promo-needs">The order must include (optional)</FieldLabel>
          {targetSelect('promo-needs', needs || 'none', (v) => setNeeds(v === 'none' ? '' : v), {
            value: 'none',
            label: 'Anything',
          })}
        </Field>
        <Field>
          <FieldLabel htmlFor="promo-needs-qty">How many</FieldLabel>
          <Input
            id="promo-needs-qty"
            inputMode="numeric"
            value={needsQty}
            disabled={needs === ''}
            onChange={(e) => setNeedsQty(e.target.value)}
          />
        </Field>
      </div>
      <Field orientation="horizontal">
        <Switch id="promo-timed" checked={timed} onCheckedChange={setTimed} />
        <FieldLabel htmlFor="promo-timed">Only at certain times (happy hour)</FieldLabel>
      </Field>
      {timed && (
        <>
          <ToggleGroup
            type="multiple"
            variant="outline"
            className="w-full"
            value={days}
            onValueChange={setDays}
            aria-label="Days"
          >
            {DAYS.map((d, i) => (
              <ToggleGroupItem key={d} value={String(i)} className="flex-1 px-0">
                {d}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="promo-start">From</FieldLabel>
              <Input
                id="promo-start"
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="promo-end">Until</FieldLabel>
              <Input
                id="promo-end"
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </Field>
          </div>
          <FieldDescription>
            In each store's time zone. No days chosen means every day. An until earlier than the
            from runs past midnight.
          </FieldDescription>
        </>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="promo-from">Starts on (optional)</FieldLabel>
          <Input
            id="promo-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="promo-until">Ends on (optional)</FieldLabel>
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
  targets: TargetOption[],
  currency: string,
) {
  const payment = p.conditions.find((c) => c.kind === 'payment')
  const min = p.conditions.find((c) => c.kind === 'min_subtotal')
  const contains = p.conditions.find((c) => c.kind === 'contains')
  const schedule = p.conditions.find((c) => c.kind === 'schedule')
  const targetLabel = (t: PromotionTarget) =>
    targets.find((o) => o.value === targetKey(t))?.label ?? 'chosen items'
  const r = p.reward
  const reward =
    r.kind === 'free_item'
      ? `${r.quantity > 1 ? `${r.quantity} × ` : ''}${variants.find((v) => v.id === r.variantId)?.label ?? 'an item'} free`
      : r.kind === 'percent_off'
        ? `${r.bps / 100}% off ${r.target === 'order' ? 'the order' : targetLabel(r.target)}`
        : `${money(r.minor, currency)} off`
  const when = [
    p.trigger === 'CODE'
      ? `Code ${p.code ?? ''}`
      : payment?.kind === 'payment'
        ? `Paid in full with ${modules.find((m) => m.provider === payment.provider)?.label ?? payment.provider}`
        : 'Automatically',
    ...(schedule?.kind === 'schedule' ? [scheduleLabel(schedule)] : []),
    ...(min?.kind === 'min_subtotal' && min.minor > 0 ? [`${money(min.minor, currency)}+`] : []),
    ...(contains?.kind === 'contains'
      ? [
          `with ${contains.quantity > 1 ? `${contains.quantity} × ` : ''}${targetLabel(contains.target)}`,
        ]
      : []),
    ...(p.maxRedemptions ? [`up to ${p.maxRedemptions} uses`] : []),
  ].join(', ')
  return { reward, when }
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
  const categories = useAll<Category>('/categories')
  const modules = usePaymentModules()
  const canEdit = tenant.can('MANAGER')
  const variants = variantOptions(items.data ?? [])
  const targets = targetOptions(items.data ?? [], categories.data ?? [])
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
      targets={targets}
      trigger={trigger}
    />
  )

  return (
    <>
      <PageHeader
        title="Promotions"
        description="Discounts and free items that apply by themselves, at certain times or when paid a certain way, or with a promo code entered at the register."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived
            </label>
            {canEdit &&
              dialog(
                <Button>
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
                ? 'For example, 20% off pastries from 3 to 5pm, or the code WELCOME10 for 10% off. Set up a payment module (such as USDC) to reward paying with it.'
                : 'For example, 20% off pastries from 3 to 5pm, a free espresso with any order paid in USDC, or the code WELCOME10 for 10% off.'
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
                <TableHead className="text-right">Given</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {promotions.data.map((p) => {
                const d = describe(p, modules.data ?? [], variants, targets, tenant.currency)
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
                    <TableCell className="text-right tabular-nums">
                      {money(p.discountMinor, tenant.currency)}
                    </TableCell>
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
