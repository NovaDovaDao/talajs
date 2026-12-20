import type { CheckoutView } from '@talajs/contracts'
import type { Translator } from '@talajs/contracts/i18n'
import { Button } from '@talajs/ui/components/button'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Copy, Loader2, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { errorText, usePageTranslator } from './i18n'
import { type CheckoutApi, CheckoutPage, useChannelTheme } from './page'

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

const walletError = (tr: Translator, error: unknown) => {
  if ((error as { code?: number }).code === 4001) return tr.t('checkout.walletCanceled')
  return errorText(tr, error)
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
  const tr = usePageTranslator(view.data?.locale)
  useChannelTheme(view.data?.theme)

  if (view.isPending) {
    return (
      <CheckoutPage title={tr.t('checkout.title')}>
        <Loader2 className="mx-auto size-6 animate-spin" />
      </CheckoutPage>
    )
  }
  if (view.error || !view.data) {
    return (
      <CheckoutPage title={tr.t('checkout.title')}>
        <p className="text-sm text-muted-foreground">{tr.t('checkout.invalid')}</p>
      </CheckoutPage>
    )
  }
  const v = view.data
  const total = tr.money(v.totalMinor, v.currency)
  if (v.status === 'SUCCESS') {
    return (
      <CheckoutPage title={v.businessName}>
        <div className="flex flex-col items-center gap-2 py-4 text-center">
          <CheckCircle2 className="size-12 text-(--success)" />
          <p className="font-heading text-lg font-semibold">
            {tr.t('checkout.paid', { amount: total })}
          </p>
          <p className="text-sm text-muted-foreground">{tr.t('checkout.thanks')}</p>
          {orderToken && (
            <Button asChild variant="outline" className="mt-2">
              <a href={`${window.location.pathname.replace(/[^/]+\/?$/, '')}order/${orderToken}`}>
                {tr.t('checkout.seeOrder')}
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
        <p className="text-sm text-muted-foreground">{tr.t('checkout.closed')}</p>
      </CheckoutPage>
    )
  }

  // Paid on a page the provider hosts (e.g. Wompi): send the customer there.
  const hosted = (v.data as { redirectUrl?: unknown } | null)?.redirectUrl
  if (typeof hosted === 'string' && /^https:\/\//.test(hosted)) {
    return <Redirect url={hosted} business={v.businessName} total={total} tr={tr} />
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
        setError(walletError(tr, e))
      }
    }
    return (
      <CheckoutPage title={v.businessName} description={tr.t('checkout.test', { amount: total })}>
        <div className="grid grid-cols-2 gap-2">
          <Button size="lg" onClick={() => answer(true)}>
            {tr.t('checkout.approve')}
          </Button>
          <Button size="lg" variant="outline" onClick={() => answer(false)}>
            {tr.t('checkout.decline')}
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
      if (!from) throw new Error(tr.t('checkout.noAccount'))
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
      setError(walletError(tr, e))
    } finally {
      setStep('idle')
    }
  }
  const here = window.location.href
  return (
    <CheckoutPage
      title={v.businessName}
      description={tr.t('checkout.usdc', { amount: total, network: data.network.name })}
    >
      <div className="flex flex-col gap-4">
        <div className="rounded-md border p-4 text-center">
          <p className="font-heading text-3xl font-semibold">
            <span className="tala-amount">{Number(data.amount).toFixed(2)}</span> USDC
          </p>
          <p className="text-xs text-muted-foreground">
            {tr.t('checkout.noFee', { business: v.businessName })}
          </p>
        </div>
        {wallet ? (
          <Button size="lg" onClick={pay} disabled={step !== 'idle'}>
            {step === 'idle' ? (
              <>
                <Wallet /> {tr.t('checkout.payWallet')}
              </>
            ) : (
              <>
                <Loader2 className="animate-spin" />
                {step === 'connecting'
                  ? tr.t('checkout.connecting')
                  : step === 'signing'
                    ? tr.t('checkout.confirm')
                    : tr.t('checkout.paying')}
              </>
            )}
          </Button>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{tr.t('checkout.openWallet')}</p>
            <Button asChild variant="outline">
              <a href={`https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(here)}`}>
                {tr.t('checkout.openCoinbase')}
              </a>
            </Button>
            <Button asChild variant="outline">
              <a
                href={`https://metamask.app.link/dapp/${window.location.host}${window.location.pathname}`}
              >
                {tr.t('checkout.openMetaMask')}
              </a>
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                navigator.clipboard
                  ?.writeText(here)
                  .then(() => toast.success(tr.t('checkout.copied')))
              }
            >
              <Copy /> {tr.t('checkout.copyLink')}
            </Button>
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">
          {tr.t('checkout.signNote', {
            amount: Number(data.amount).toFixed(2),
            business: v.businessName,
            address: `${data.payTo.slice(0, 6)}…${data.payTo.slice(-4)}`,
          })}
        </p>
      </div>
    </CheckoutPage>
  )
}

function Redirect({
  url,
  business,
  total,
  tr,
}: {
  url: string
  business: string
  total: string
  tr: Translator
}) {
  useEffect(() => {
    window.location.replace(url)
  }, [url])
  return (
    <CheckoutPage title={business} description={tr.t('checkout.pay', { amount: total })}>
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <Loader2 className="size-6 animate-spin" />
        <p className="text-sm text-muted-foreground">{tr.t('checkout.opening')}</p>
        <Button asChild variant="outline">
          <a href={url}>{tr.t('checkout.continue')}</a>
        </Button>
      </div>
    </CheckoutPage>
  )
}
