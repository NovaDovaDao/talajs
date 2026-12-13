import type { LoyaltyProgram, LoyaltyTier } from '@talajs/contracts'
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
import { Switch } from '@talajs/ui/components/switch'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { MoneyInput } from '@/components/money-input'
import { PageBody, PageHeader } from '@/components/page'
import { ErrorState, Loading } from '@/components/states'
import { useAction, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

/** "1.1×" from basis points. */
export const multiplierLabel = (bps: number) => `${Number((bps / 10_000).toFixed(2))}×`

/** The percentage back a customer gets: what $1 of points is worth per $1 spent. */
export const percentBack = (pointsPerUnit: number, redemptionRate: number) =>
  Number(((pointsPerUnit / redemptionRate) * 100).toFixed(2))

/** One whole unit of the currency, as people write it: "$1". */
export const oneUnit = (currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(
    1,
  )

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null)

interface TierRow {
  minOrders: string
  multiplier: string
}

function ProgramForm({ program, canEdit }: { program: LoyaltyProgram; canEdit: boolean }) {
  const tenant = useTenant()
  const currency = tenant.currency
  const unit = oneUnit(currency)
  const [active, setActive] = useState(program.active)
  const [earn, setEarn] = useState(String(program.pointsPerUnit))
  const [redeem, setRedeem] = useState(String(program.redemptionRate))
  const [minimum, setMinimum] = useState<number | null>(program.minimumSpendMinor)
  const [cap, setCap] = useState(String(program.maxPointsPerOrder))
  const [bounty, setBounty] = useState(String(program.referrerBounty))
  const [welcome, setWelcome] = useState(String(program.refereeWelcome))
  const [tiers, setTiers] = useState<TierRow[]>(
    program.tiers.map((t) => ({
      minOrders: String(t.minOrders),
      multiplier: String(t.multiplierBps / 10_000),
    })),
  )

  const parsedTiers = tiers.map((t): LoyaltyTier | null => {
    const minOrders = whole(t.minOrders)
    const multiplier = Number(t.multiplier)
    if (!minOrders || minOrders < 1 || !Number.isFinite(multiplier)) return null
    if (multiplier < 1 || multiplier > 10) return null
    return { minOrders, multiplierBps: Math.round(multiplier * 10_000) }
  })
  const values = {
    pointsPerUnit: whole(earn),
    redemptionRate: whole(redeem),
    maxPointsPerOrder: whole(cap),
    referrerBounty: whole(bounty),
    refereeWelcome: whole(welcome),
  }
  const tiersValid =
    parsedTiers.every((t) => t !== null) &&
    new Set(parsedTiers.map((t) => t?.minOrders)).size === parsedTiers.length
  const valid =
    !!values.pointsPerUnit &&
    !!values.redemptionRate &&
    values.maxPointsPerOrder !== null &&
    values.referrerBounty !== null &&
    values.refereeWelcome !== null &&
    minimum !== null &&
    tiersValid

  const save = useAction(
    (_: void, { api, tenant }) =>
      api.put<LoyaltyProgram>(tenant.path('/loyalty'), {
        active,
        ...values,
        minimumSpendMinor: minimum,
        tiers: parsedTiers,
      }),
    { success: 'Loyalty saved' },
  )

  const back =
    values.pointsPerUnit && values.redemptionRate
      ? percentBack(values.pointsPerUnit, values.redemptionRate)
      : null

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && canEdit) save.mutate()
      }}
    >
      <fieldset disabled={!canEdit} className="contents">
        <Card>
          <CardHeader>
            <CardTitle>Points</CardTitle>
            <CardDescription>
              Customers earn points when an order with them on it is completed, and spend them as
              money off at the register. Refunds take points back.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <label className="flex items-center gap-3 text-sm font-medium">
              <Switch checked={active} onCheckedChange={setActive} aria-label="Loyalty points on" />
              {active ? 'Customers earn and spend points' : 'Off: nobody earns or spends points'}
            </label>
            <div className="flex flex-wrap items-start gap-4">
              <Field className="w-44">
                <FieldLabel htmlFor="ly-earn">Points per {unit} spent</FieldLabel>
                <Input
                  id="ly-earn"
                  inputMode="numeric"
                  value={earn}
                  onChange={(e) => setEarn(e.target.value)}
                />
              </Field>
              <Field className="w-44">
                <FieldLabel htmlFor="ly-redeem">Points for {unit} off</FieldLabel>
                <Input
                  id="ly-redeem"
                  inputMode="numeric"
                  value={redeem}
                  onChange={(e) => setRedeem(e.target.value)}
                />
              </Field>
              {back !== null && (
                <p className="mt-6 text-sm text-muted-foreground" data-percent-back>
                  That's {back}% back.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-start gap-4">
              <Field className="w-44">
                <FieldLabel htmlFor="ly-min">Minimum order</FieldLabel>
                <MoneyInput id="ly-min" value={minimum} onChange={setMinimum} currency={currency} />
                <FieldDescription>Smaller orders earn nothing.</FieldDescription>
              </Field>
              <Field className="w-44">
                <FieldLabel htmlFor="ly-cap">Most points per order</FieldLabel>
                <Input
                  id="ly-cap"
                  inputMode="numeric"
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                />
                <FieldDescription>0 means no limit.</FieldDescription>
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Regulars</CardTitle>
            <CardDescription>
              Customers with more completed orders earn faster. Orders refunded in full don't count.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {tiers.map((t, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
              <div key={i} className="flex items-end gap-3" data-tier>
                <Field className="w-36">
                  <FieldLabel htmlFor={`ly-tier-${i}`}>From orders</FieldLabel>
                  <Input
                    id={`ly-tier-${i}`}
                    inputMode="numeric"
                    value={t.minOrders}
                    onChange={(e) =>
                      setTiers(
                        tiers.map((x, j) => (j === i ? { ...x, minOrders: e.target.value } : x)),
                      )
                    }
                  />
                </Field>
                <Field className="w-36">
                  <FieldLabel htmlFor={`ly-mult-${i}`}>Earn ×</FieldLabel>
                  <Input
                    id={`ly-mult-${i}`}
                    inputMode="decimal"
                    value={t.multiplier}
                    onChange={(e) =>
                      setTiers(
                        tiers.map((x, j) => (j === i ? { ...x, multiplier: e.target.value } : x)),
                      )
                    }
                  />
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Remove this level"
                  onClick={() => setTiers(tiers.filter((_, j) => j !== i))}
                >
                  <X />
                </Button>
              </div>
            ))}
            {!tiersValid && (
              <p className="text-sm text-destructive">
                Each level needs a different number of orders, and earns between 1× and 10×.
              </p>
            )}
            {tiers.length < 10 && (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() => setTiers([...tiers, { minOrders: '', multiplier: '1.5' }])}
              >
                <Plus /> Add a level
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Referrals</CardTitle>
            <CardDescription>
              Set who referred a customer on their page. On that customer's first order that earns
              points, both get these. 0 turns it off.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-start gap-4">
            <Field className="w-44">
              <FieldLabel htmlFor="ly-bounty">For whoever referred them</FieldLabel>
              <Input
                id="ly-bounty"
                inputMode="numeric"
                value={bounty}
                onChange={(e) => setBounty(e.target.value)}
              />
            </Field>
            <Field className="w-44">
              <FieldLabel htmlFor="ly-welcome">Welcome bonus</FieldLabel>
              <Input
                id="ly-welcome"
                inputMode="numeric"
                value={welcome}
                onChange={(e) => setWelcome(e.target.value)}
              />
            </Field>
          </CardContent>
        </Card>
      </fieldset>

      {canEdit ? (
        <Button type="submit" className="self-start" disabled={!valid || save.isPending}>
          Save
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">Only owners can change these.</p>
      )}
    </form>
  )
}

export function Loyalty() {
  const tenant = useTenant()
  const program = useResource<LoyaltyProgram>('/loyalty')
  if (program.error) return <ErrorState error={program.error} />
  return (
    <>
      <PageHeader title="Loyalty" />
      <PageBody className="max-w-3xl">
        {program.data ? (
          <ProgramForm program={program.data} canEdit={tenant.role === 'OWNER'} />
        ) : (
          <Loading rows={6} />
        )}
      </PageBody>
    </>
  )
}
