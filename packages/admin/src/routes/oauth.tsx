import { Button } from '@talajs/ui/components/button'
import { useQuery } from '@tanstack/react-query'
import { Building2, Check, ChevronRight, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { SignInForm } from '@/components/sign-in-form'
import { Loading } from '@/components/states'
import { AuthError, type OAuthBusiness } from '@/lib/better-auth'
import { useApp, useMe } from '@/lib/session'
import { AuthPage } from './sign-in'

/**
 * The screens an MCP client (such as a Claude custom connector) sends people through:
 * sign in → choose a business → consent. Each one receives Better Auth's signed query string
 * and passes it back unchanged.
 */
const signedQuery = () => location.search.slice(1)
const param = (name: string) => new URLSearchParams(location.search).get(name)

const ROLE = { OWNER: 'Owner', MANAGER: 'Manager', STAFF: 'Staff' } as const

function Problem({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-destructive">{children}</p>
}

const messageOf = (e: unknown) =>
  e instanceof AuthError ? e.message : 'Something went wrong. Start again from the app.'

export function OAuthSignIn() {
  const { auth } = useApp()
  const me = useMe()
  const client = useQuery({
    queryKey: ['oauth-client', param('client_id')],
    queryFn: () => auth.client?.oauthClient(param('client_id') ?? '') ?? null,
    retry: false,
  })
  if (!auth.client) return <NotConfigured />
  const back = auth.client.authorizeUrl(signedQuery())
  const name = client.data?.client_name ?? 'An app'
  return (
    <AuthPage
      title={`Connect ${name}`}
      description="Sign in to choose a business and decide what it can do."
    >
      {me.isSuccess && me.data.kind === 'staff' ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            Signed in as <span className="font-medium">{me.data.email ?? me.data.subject}</span>.
          </p>
          <Button onClick={() => location.assign(back)}>Continue</Button>
        </div>
      ) : (
        <SignInForm next={back} onSignedIn={() => location.assign(back)} />
      )}
    </AuthPage>
  )
}

export function OAuthBusinessPicker() {
  const { auth } = useApp()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ['oauth-businesses'],
    queryFn: () => auth.client?.oauthBusinesses() ?? null,
    retry: false,
  })
  if (!auth.client) return <NotConfigured />
  const choose = async (b: OAuthBusiness) => {
    setPending(b.tenantId)
    setError(null)
    try {
      await auth.client?.chooseBusiness(b.tenantId)
      const next = await auth.client?.oauthContinue(signedQuery())
      if (next) location.assign(next.url)
    } catch (e) {
      setError(messageOf(e))
      setPending(null)
    }
  }
  return (
    <AuthPage
      title="Which business?"
      description="The connection works with one business. Connect again to use another."
    >
      {list.isPending ? (
        <Loading rows={2} />
      ) : list.error ? (
        <Problem>{messageOf(list.error)}</Problem>
      ) : list.data?.businesses.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          You're not a member of any business yet. Ask an owner or manager for an invitation.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {list.data?.businesses.map((b) => (
            <Button
              key={b.tenantId}
              variant="outline"
              className="h-auto justify-start py-3"
              disabled={pending !== null}
              onClick={() => choose(b)}
            >
              <Building2 />
              <span className="flex-1 text-left">
                <span className="block font-medium">{b.tenantName}</span>
                <span className="block text-xs text-muted-foreground">{ROLE[b.role]}</span>
              </span>
              <ChevronRight />
            </Button>
          ))}
          {error && <Problem>{error}</Problem>}
        </div>
      )}
    </AuthPage>
  )
}

/** What a connection can do, in plain words, from the person's role and the requested scopes. */
function abilities(role: OAuthBusiness['role'], scopes: string[]) {
  const lines = [
    'See the menu, modifier options, stock levels, orders and sales.',
    'Work out from sales which options customers choose.',
  ]
  if (scopes.includes('tala:write')) {
    lines.push(
      role === 'STAFF'
        ? 'Prepare stock changes. Nothing changes until you confirm each one.'
        : 'Prepare changes to the menu, modifiers, categories and stock. Nothing changes until you confirm each one.',
    )
  }
  lines.push(
    `It acts as you (${ROLE[role].toLowerCase()}) and can never do more than you can in this admin.`,
  )
  return lines
}

export function OAuthConsent() {
  const { auth } = useApp()
  const me = useMe()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const info = useQuery({
    queryKey: ['oauth-consent', param('client_id')],
    queryFn: async () => {
      const [client, businesses] = await Promise.all([
        auth.client?.oauthClient(param('client_id') ?? ''),
        auth.client?.oauthBusinesses(),
      ])
      return { client, businesses }
    },
    retry: false,
  })
  if (!auth.client) return <NotConfigured />
  const decide = async (accept: boolean) => {
    setPending(true)
    setError(null)
    try {
      const next = await auth.client?.oauthConsent(accept, signedQuery())
      if (next) location.assign(next.url)
    } catch (e) {
      setError(messageOf(e))
      setPending(false)
    }
  }
  if (info.isPending) {
    return (
      <AuthPage title="Connect an app">
        <Loading rows={3} />
      </AuthPage>
    )
  }
  if (info.error || !info.data.businesses) {
    return (
      <AuthPage title="Connect an app">
        <Problem>{messageOf(info.error)}</Problem>
      </AuthPage>
    )
  }
  const { client, businesses } = info.data
  const business = businesses.businesses.find((b) => b.tenantId === businesses.chosenTenantId)
  const scopes = (param('scope') ?? '').split(' ')
  const name = client?.client_name ?? 'This app'
  const redirect = (() => {
    try {
      return new URL(param('redirect_uri') ?? '').host
    } catch {
      return null
    }
  })()
  return (
    <AuthPage
      title={`Allow ${name} to use ${business?.tenantName ?? 'your business'}?`}
      description={
        <>
          The name "{name}" is supplied by the app itself.
          {redirect && <> You'll be sent back to {redirect}.</>}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {business ? (
          <ul className="flex flex-col gap-2 text-sm">
            {abilities(business.role, scopes).map((line) => (
              <li key={line} className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                {line}
              </li>
            ))}
          </ul>
        ) : (
          <Problem>Choose a business first: start again from the app.</Problem>
        )}
        <p className="flex gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0" />
          Signed in as {me.data?.email ?? '…'}. Disconnect it at any time under Your account →
          Connected apps.
        </p>
        {error && <Problem>{error}</Problem>}
        <div className="flex gap-2">
          <Button className="flex-1" disabled={pending || !business} onClick={() => decide(true)}>
            Allow
          </Button>
          <Button variant="outline" disabled={pending} onClick={() => decide(false)}>
            Deny
          </Button>
        </div>
      </div>
    </AuthPage>
  )
}

function NotConfigured() {
  return (
    <AuthPage title="Not available">
      <p className="text-sm text-muted-foreground">
        Connecting apps needs built-in sign-in, which isn't enabled for this admin.
      </p>
    </AuthPage>
  )
}
