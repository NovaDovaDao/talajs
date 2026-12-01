import { Check } from 'lucide-react'
import type { ReactNode } from 'react'

export interface Choice {
  id: string
  label: string
  /** Shown on the right, never wrapping into the label (e.g. "+$0.75"). */
  detail?: string
}

/**
 * Pick one, as big segmented buttons. For short lists (sizes, milk): up to 4 fit on a phone.
 * `allowNone` lets a second tap clear an optional choice.
 */
export function Segmented({
  label,
  choices,
  value,
  onChange,
  allowNone = false,
}: {
  label: string
  choices: Choice[]
  value: string | null
  onChange: (id: string | null) => void
  allowNone?: boolean
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(${Math.min(choices.length, 4)}, minmax(0, 1fr))` }}
    >
      {choices.map((c) => {
        const on = value === c.id
        return (
          // biome-ignore lint/a11y/useSemanticElements: a styled radio button (role and aria-checked)
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(on && allowNone ? null : c.id)}
            className={`flex min-h-12 flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center text-sm font-medium transition focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none ${on ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-accent'}`}
          >
            <span className="leading-tight">{c.label}</span>
            {c.detail && (
              <span
                className={`text-xs tabular-nums ${on ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}
              >
                {c.detail}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

/** Full-width rows, at least 48px: name on the left, price change on the right. */
export function OptionRows({
  label,
  choices,
  selected,
  multiple,
  onToggle,
}: {
  label: string
  choices: Choice[]
  selected: string[]
  multiple: boolean
  onToggle: (id: string) => void
}) {
  const rows = choices.map((c) => {
    const on = selected.includes(c.id)
    const body = (
      <>
        <Indicator on={on} round={!multiple} />
        <span className="min-w-0 flex-1 text-base">{c.label}</span>
        {c.detail && (
          <span className="shrink-0 text-sm whitespace-nowrap text-muted-foreground tabular-nums">
            {c.detail}
          </span>
        )}
      </>
    )
    const props = {
      type: 'button' as const,
      onClick: () => onToggle(c.id),
      className: ROW,
    }
    return multiple ? (
      // biome-ignore lint/a11y/useSemanticElements: a styled checkbox (role and aria-checked)
      <button key={c.id} {...props} role="checkbox" aria-checked={on}>
        {body}
      </button>
    ) : (
      // biome-ignore lint/a11y/useSemanticElements: a styled radio button (role and aria-checked)
      <button key={c.id} {...props} role="radio" aria-checked={on}>
        {body}
      </button>
    )
  })
  return multiple ? (
    <fieldset aria-label={label} className="flex flex-col">
      {rows}
    </fieldset>
  ) : (
    <div role="radiogroup" aria-label={label} className="flex flex-col">
      {rows}
    </div>
  )
}

const ROW =
  'flex min-h-12 w-full items-center gap-3 border-b px-1 text-left last:border-b-0 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none'

function Indicator({ on, round }: { on: boolean; round: boolean }): ReactNode {
  return (
    <span
      aria-hidden
      className={`flex size-6 shrink-0 items-center justify-center border-2 ${round ? 'rounded-full' : 'rounded-md'} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-input'}`}
    >
      {on && <Check className="size-4" strokeWidth={3} />}
    </span>
  )
}
