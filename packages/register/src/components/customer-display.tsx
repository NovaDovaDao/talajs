import { Coffee, ShoppingBag } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'
import type { DisplayOrder, DisplayQr, DisplayState } from '../display'
import { money } from '../money'

function Lines({ order }: { order: DisplayOrder }) {
  const end = useRef<HTMLLIElement>(null)
  const count = order.lines.length
  // The newest line in view: it's the one the customer just heard rung up.
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [count])
  return (
    <ul className="flex flex-col divide-y">
      {order.lines.map((l, i) => (
        <li
          key={l.key}
          ref={i === count - 1 ? end : undefined}
          className="flex items-center gap-4 py-4"
        >
          {l.imageUrl ? (
            <img
              src={l.imageUrl}
              alt=""
              className="size-16 shrink-0 rounded-lg object-cover"
              onError={(e) => {
                e.currentTarget.hidden = true
              }}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <div className="text-2xl font-medium">
              {l.quantity > 1 && <span className="tabular-nums">{l.quantity} × </span>}
              {l.name}
            </div>
            {l.detail && <div className="text-lg text-muted-foreground">{l.detail}</div>}
          </div>
          <span className="text-2xl tabular-nums">{money(l.amountMinor, order.currency)}</span>
        </li>
      ))}
    </ul>
  )
}

function Totals({ order, children }: { order: DisplayOrder; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 text-xl">
      {order.discountMinor > 0 && (
        <div className="flex justify-between">
          <span>Discounts</span>
          <span className="tabular-nums">−{money(order.discountMinor, order.currency)}</span>
        </div>
      )}
      {order.taxMinor > 0 && (
        <div className="flex justify-between text-muted-foreground">
          <span>{order.pricesIncludeTax ? 'Includes tax' : 'Tax'}</span>
          <span className="tabular-nums">{money(order.taxMinor, order.currency)}</span>
        </div>
      )}
      {children}
    </div>
  )
}

function Big({ label, amount }: { label: string; amount: string }) {
  return (
    <div className="flex flex-col gap-1 border-t pt-4">
      <span className="text-xl text-muted-foreground">{label}</span>
      <span
        className="font-heading text-6xl font-semibold tabular-nums"
        aria-live="polite"
        aria-atomic
      >
        {amount}
      </span>
    </div>
  )
}

function Scan({ qr, renderQr }: { qr: DisplayQr; renderQr: (url: string) => ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl bg-white p-6 text-center text-black">
      <div className="w-full max-w-72">{renderQr(qr.url)}</div>
      <p className="text-xl font-medium">Scan to pay with {qr.label}</p>
    </div>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      {children}
    </div>
  )
}

/**
 * The screen the customer sees: their order as it's rung up, what to pay (with a QR code for
 * phone payments) and a thank-you. It shows only what the register sends.
 */
export function CustomerDisplay({
  state,
  renderQr,
}: {
  /** Undefined until the register sends something. */
  state: DisplayState | undefined
  /** Draws a QR code for a URL (the host has a QR library; the register package doesn't). */
  renderQr: (url: string) => ReactNode
}) {
  if (!state) {
    return (
      <Centered>
        <Coffee className="size-12 text-muted-foreground" />
        <p className="text-xl text-muted-foreground">Waiting for the register…</p>
      </Centered>
    )
  }
  if (state.kind === 'idle') {
    return (
      <Centered>
        <Coffee className="size-16" />
        <h1 className="font-heading text-5xl font-semibold">Welcome to {state.storeName}</h1>
      </Centered>
    )
  }
  if (state.kind === 'done') {
    return (
      <Centered>
        <h1 className="font-heading text-6xl font-semibold">Thank you!</h1>
        {state.changeMinor > 0 ? (
          <p className="text-3xl">
            Your change:{' '}
            <span className="font-semibold tabular-nums">
              {money(state.changeMinor, state.currency)}
            </span>
          </p>
        ) : (
          <p className="text-2xl text-muted-foreground">Enjoy, and see you soon.</p>
        )}
      </Centered>
    )
  }

  const paying = state.kind === 'pay'
  return (
    <div className="grid h-full min-h-0 grid-rows-[1fr_auto] landscape:grid-cols-[3fr_2fr] landscape:grid-rows-1">
      <section className="min-h-0 overflow-y-auto px-8 py-6" aria-label="Your order">
        <h1 className="mb-2 text-lg text-muted-foreground">{state.storeName}</h1>
        {state.lines.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
            <ShoppingBag className="size-10" />
          </div>
        ) : (
          <Lines order={state} />
        )}
      </section>
      <aside className="flex flex-col justify-end gap-6 border-t bg-muted/40 px-8 py-6 landscape:border-t-0 landscape:border-l">
        {paying && state.qr && <Scan qr={state.qr} renderQr={renderQr} />}
        <Totals order={state}>
          {paying && state.paidMinor > 0 && (
            <div className="flex justify-between">
              <span>Paid</span>
              <span className="tabular-nums">{money(state.paidMinor, state.currency)}</span>
            </div>
          )}
        </Totals>
        <Big
          label={paying && state.paidMinor > 0 ? 'Left to pay' : 'Total'}
          amount={money(paying ? state.dueMinor : state.totalMinor, state.currency)}
        />
      </aside>
    </div>
  )
}
