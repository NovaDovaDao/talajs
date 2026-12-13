import { type ExtraTender, NOTICE, Register as RegisterScreen, useWakeLock } from '@talajs/register'
import { Button } from '@talajs/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@talajs/ui/components/dropdown-menu'
import { SidebarTrigger } from '@talajs/ui/components/sidebar'
import { Coffee, Maximize2, Minimize2, Monitor, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { CheckoutDialog } from '@/components/checkout-dialog'
import { ClockButton, useOnRegister } from '@/components/clock-dialog'
import { Confirm } from '@/components/confirm'
import { PageHeader } from '@/components/page'
import { EmptyState } from '@/components/states'
import { useCounterMode } from '@/lib/counter-mode'
import { useCustomerDisplay } from '@/lib/display'
import { useCheckoutModules } from '@/lib/payments'
import { errorMessage } from '@/lib/queries'
import { useOnlineRegisterData } from '@/lib/register-data'
import { useTenant } from '@/lib/session'

/** Opens the customer display in a new window; when it's open, offers to bring it back or stop. */
function DisplayButton({ display }: { display: ReturnType<typeof useCustomerDisplay> }) {
  if (!display.paired) {
    return (
      <Button
        variant="outline"
        className="h-11 min-w-11"
        aria-label="Customer display: open a window to show customers their order"
        title="Customer display"
        onClick={display.open}
      >
        <Monitor />
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="h-11 min-w-11 border-primary text-primary"
          aria-label="Customer display is on"
          title="Customer display is on"
        >
          <Monitor />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={display.open}>Show the display window</DropdownMenuItem>
        <DropdownMenuItem onSelect={display.stop}>Turn off the display</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CounterModeButton() {
  const [on, set] = useCounterMode()
  if (!on) {
    return (
      <Button
        variant="outline"
        className="h-11 min-w-11"
        aria-label="Counter mode: full screen, no admin menus"
        title="Counter mode"
        onClick={() => set(true)}
      >
        <Maximize2 />
      </Button>
    )
  }
  // Leaving takes a deliberate second step, so a customer-facing tablet stays put.
  return (
    <Confirm
      trigger={
        <Button variant="outline" className="h-11 min-w-11" aria-label="Leave counter mode">
          <Minimize2 />
        </Button>
      }
      title="Leave counter mode?"
      description="The admin's menus come back. Sales and the cart aren't affected."
      confirmLabel="Leave counter mode"
      onConfirm={() => set(false)}
    />
  )
}

export function Register() {
  const tenant = useTenant()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const orderId = params.get('order')
  const store = tenant.stores.find((s) => s.id === tenant.storeId)
  const [onRegister] = useOnRegister(tenant.storeId)
  const data = useOnlineRegisterData(store, onRegister?.id ?? null)
  const modules = useCheckoutModules()
  const [counter] = useCounterMode()
  useWakeLock(counter)
  const display = useCustomerDisplay(store?.id ?? null)

  const extras = useMemo<ExtraTender[]>(
    () =>
      modules.map((m) => ({
        id: m.provider,
        label: m.label,
        icon: <Wallet />,
        render: ({ order, onPaid, onClose, showOnDisplay }) => (
          <CheckoutDialog
            order={order}
            module={m}
            onPaid={onPaid}
            onClose={onClose}
            onQr={showOnDisplay}
          />
        ),
      })),
    [modules],
  )

  if (!store || !data) {
    return (
      <>
        <PageHeader title="Register" description="Choose a store in the sidebar" />
        <div className="p-4">
          <EmptyState icon={<Coffee />} title="No store selected" />
        </div>
      </>
    )
  }
  return (
    <div className="flex h-svh min-h-0 flex-col">
      <RegisterScreen
        key={data.key}
        data={data}
        title={
          <div className="flex min-w-0 items-center gap-2">
            {!counter && <SidebarTrigger className="size-11" />}
            <div className="min-w-0">
              <h1 className="truncate font-heading text-lg leading-tight font-semibold">
                Register
              </h1>
              <p className="truncate text-sm text-muted-foreground">{store.name}</p>
            </div>
          </div>
        }
        toolbar={
          <>
            <ClockButton />
            <DisplayButton display={display} />
            <CounterModeButton />
          </>
        }
        extraTenders={extras}
        initialOrderId={orderId}
        onLinesAdded={(order) => {
          if (orderId) navigate(`../orders/${order.id}`, { relative: 'path' })
        }}
        onOrderLeftOpen={(order) =>
          toast.info(`Order ${order.number} is still open in Orders & tabs`, NOTICE)
        }
        errorMessage={errorMessage}
        display={display.channel}
      />
    </div>
  )
}
