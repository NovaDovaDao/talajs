import type { PaymentModule } from '@talajs/contracts'
import { useQuery } from '@tanstack/react-query'
import { useApp, useTenant } from './session'

/** The business's payment modules (USDC, …) and whether each can take payments now. */
export function usePaymentModules() {
  const { api } = useApp()
  const tenant = useTenant()
  return useQuery({
    queryKey: ['t', tenant.tenantId, 'payment-modules'],
    queryFn: async () =>
      (await api.get<{ data: PaymentModule[] }>(tenant.path('/payment-modules'))).data,
    staleTime: 30_000,
  })
}

/** The modules the register can offer right now. */
export function useCheckoutModules() {
  const modules = usePaymentModules()
  return (modules.data ?? []).filter((m) => m.available)
}

/** True until the modules are known (so Charge doesn't skip a method that's still loading). */
export function useCheckoutModulesLoading() {
  return usePaymentModules().isPending
}

/** The page the customer opens from the QR code: `<admin>/pay/<token>`. */
export const checkoutUrl = (token: string) =>
  new URL(`pay/${token}`, new URL(document.baseURI)).href
