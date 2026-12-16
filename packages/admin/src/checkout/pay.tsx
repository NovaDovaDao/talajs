import type { CheckoutView } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Copy, Loader2, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { money } from './money'
import { type CheckoutApi, CheckoutPage } from './page'

/** EIP-1193, as injected by wallet apps' browsers (Coinbase Wallet, Base, MetaMask). */
interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}
const injected = () => (window as unknown as { ethereum?: Eip1193 }).ethereum

interface UsdcData {
  network: {
    name: string
    chainId: number
    rpcUrl: string
    explorerUrl: string
    nativeCurrency: { name: string; symbol: string; decimals: number }
  }
  payTo: string
  amount: string
  typedData: {
    domain: Record<string, unknown>
    types: Record<string, { name: string; type: string }[]>
    primaryType: string
    message: Record<string, unknown>
  }
}

async function ensureChain(wallet: Eip1193, network: UsdcData['network']) {
  const chainId = `0x${network.chainId.toString(16)}`
  try {
    await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error
    await wallet.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: network.name,
          rpcUrls: [network.rpcUrl],
          nativeCurrency: network.nativeCurrency,
          blockExplorerUrls: [network.explorerUrl],
        },
      ],
    })
  }
}

const walletError = (error: unknown) => {
  if ((error as { code?: number }).code === 4001) return 'You cancelled in your wallet.'
  if (error instanceof ApiError) return error.message
  return (error as Error).message ?? 'Something went wrong. Try again.'
}

/** Set when an online order's status page sent the customer here: the way back to it. */
const orderToken = /^#order=([A-Za-z0-9_-]+)$/.exec(window.location.hash)?.[1] ?? null

/** The customer's page, opened from the register's QR code. Public: no sign-in. */
export function Pay({ token, api }: { token: string; api: CheckoutApi }) {
  const client = useQueryClient()
  const [step, setStep] = useState<'idle' | 'connecting' | 'signing' | 'sending'>('idle')
  const [error, setError] = useState<string | null>(null)
  const view = useQuery({
    queryKey: ['checkout', token],
    queryFn: () => api.get<CheckoutView>(`/v1/checkout/${encodeURIComponent(token)}`),
    retry: false,
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 3000 : false),
  })

  if (view.isPending) {
    return (
      <CheckoutPage title="Payment">
        <Loader2 className="mx-auto size-6 animate-spin" />
      </CheckoutPage>
    )
  }
  if (view.error || !view.data) {
    return (
      <CheckoutPage title="Payment">
        <p className="text-sm text-muted-foreground">
          This payment link isn't valid. Ask for a new one at the counter.
        </p>
      </CheckoutPage>
    )
  }
  const v = view.data
  const total = money(v.totalMinor, v.currency)
  if (v.status === 'SUCCESS') {
    return (
      <CheckoutPage title={v.businessName}>
        <div className="flex flex-col items-center gap-2 py-4 text-center">
          <CheckCircle2 className="size-12 text-green-600" />
          <p className="font-heading text-lg font-semibold">Paid {total}</p>
          <p className="text-sm text-muted-foreground">Thank you!</p>
          {orderToken && (
            <Button asChild variant="outline" className="mt-2">
              <a href={`${window.location.pathname.replace(/[^/]+\/?$/, '')}order/${orderToken}`}>
                See your order
              </a>
            </Button>
          )}
        </div>
      </CheckoutPage>
    )
  }
  if (v.status !== 'PENDING') {
    return (
      <CheckoutPage title={v.businessName}>
        <p className="text-sm text-muted-foreground">
          This payment is no longer open. Ask for a new one at the counter.
        </p>
      </CheckoutPage>
    )
  }

  // Paid on a page the provider hosts (e.g. Wompi): send the customer there.
  const hosted = (v.data as { redirectUrl?: unknown } | null)?.redirectUrl
  if (typeof hosted === 'string' && /^https:\/\//.test(hosted)) {
    return <Redirect url={hosted} business={v.businessName} total={total} />
  }
  // A test module without a provider behind it.
  if ((v.data as { mock?: unknown } | null)?.mock === true) {
    const answer = async (approve: boolean) => {
      try {
        const result = await api.post<CheckoutView>(`/v1/checkout/${encodeURIComponent(token)}`, {
          data: { approve },
        })
        client.setQueryData(['checkout', token], result)
      } catch (e) {
        setError(walletError(e))
      }
    }
    return (
      <CheckoutPage title={v.businessName} description={`Pay ${total} (test: no money moves)`}>
        <div className="grid grid-cols-2 gap-2">
          <Button size="lg" onClick={() => answer(true)}>
            Approve
          </Button>
          <Button size="lg" variant="outline" onClick={() => answer(false)}>
            Decline
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </CheckoutPage>
    )
  }

  const data = v.data as UsdcData
  const wallet = injected()
  const pay = async () => {
    if (!wallet) return
    setError(null)
    try {
      setStep('connecting')
      const [from] = (await wallet.request({ method: 'eth_requestAccounts' })) as string[]
      if (!from) throw new Error('No wallet account was shared.')
      await ensureChain(wallet, data.network)
      setStep('signing')
      const typed = {
        ...data.typedData,
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
            { name: 'verifyingContract', type: 'address' },
          ],
          ...data.typedData.types,
        },
        message: { from, ...data.typedData.message },
      }
      const signature = await wallet.request({
        method: 'eth_signTypedData_v4',
        params: [from, JSON.stringify(typed)],
      })
      setStep('sending')
      const result = await api.post<CheckoutView>(`/v1/checkout/${encodeURIComponent(token)}`, {
        data: { from, signature },
      })
      client.setQueryData(['checkout', token], result)
    } catch (e) {
      setError(walletError(e))
    } finally {
      setStep('idle')
    }
  }
  const here = window.location.href
  return (
    <CheckoutPage
      title={v.businessName}
      description={`Pay ${total} in USDC on ${data.network.name}`}
    >
      <div className="flex flex-col gap-4">
        <div className="rounded-md border p-4 text-center">
          <p className="font-heading text-3xl font-semibold">
            {Number(data.amount).toFixed(2)} USDC
          </p>
          <p className="text-xs text-muted-foreground">
            No network fee for you: {v.businessName} covers it.
          </p>
        </div>
        {wallet ? (
          <Button size="lg" onClick={pay} disabled={step !== 'idle'}>
            {step === 'idle' ? (
              <>
                <Wallet /> Pay with my wallet
              </>
            ) : (
              <>
                <Loader2 className="animate-spin" />
                {step === 'connecting'
                  ? 'Connecting…'
                  : step === 'signing'
                    ? 'Confirm in your wallet…'
                    : 'Paying…'}
              </>
            )}
          </Button>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              Open this page in your wallet app to pay:
            </p>
            <Button asChild variant="outline">
              <a href={`https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(here)}`}>
                Open in Coinbase Wallet or Base
              </a>
            </Button>
            <Button asChild variant="outline">
              <a
                href={`https://metamask.app.link/dapp/${window.location.host}${window.location.pathname}`}
              >
                Open in MetaMask
              </a>
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                navigator.clipboard?.writeText(here).then(() => toast.success('Link copied'))
              }
            >
              <Copy /> Copy link
            </Button>
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">
          You'll be asked to sign a payment of exactly {Number(data.amount).toFixed(2)} USDC to{' '}
          {v.businessName} ({data.payTo.slice(0, 6)}…{data.payTo.slice(-4)}). Nothing else.
        </p>
      </div>
    </CheckoutPage>
  )
}

function Redirect({ url, business, total }: { url: string; business: string; total: string }) {
  useEffect(() => {
    window.location.replace(url)
  }, [url])
  return (
    <CheckoutPage title={business} description={`Pay ${total}`}>
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <Loader2 className="size-6 animate-spin" />
        <p className="text-sm text-muted-foreground">Opening the payment page…</p>
        <Button asChild variant="outline">
          <a href={url}>Continue to payment</a>
        </Button>
      </div>
    </CheckoutPage>
  )
}
