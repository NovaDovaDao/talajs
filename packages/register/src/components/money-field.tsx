import { minorUnitDigits } from '@talajs/contracts'
import { Input } from '@talajs/ui/components/input'
import { useEffect, useId, useState } from 'react'
import { parseMoney, toMoneyInput } from '../money'

/** An amount in minor units, typed as a decimal ("4.50" ↔ 450), with a numeric keyboard. */
export function MoneyField({
  label,
  value,
  onChange,
  currency,
  placeholder,
}: {
  label: string
  value: number | null
  onChange: (minor: number | null) => void
  currency: string
  placeholder?: string
}) {
  const id = useId()
  const [text, setText] = useState(value === null ? '' : toMoneyInput(value, currency))
  useEffect(() => {
    if (value === null) return
    if (parseMoney(text, currency) !== value) setText(toMoneyInput(value, currency))
  }, [value, currency, text])
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        inputMode={minorUnitDigits(currency) > 0 ? 'decimal' : 'numeric'}
        autoComplete="off"
        className="h-12 text-lg tabular-nums"
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value)
          onChange(e.target.value.trim() === '' ? null : parseMoney(e.target.value, currency))
        }}
      />
    </div>
  )
}
