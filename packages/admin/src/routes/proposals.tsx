import type { Proposal, Tenant } from '@talajs/contracts'
import { formatMoney } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Switch } from '@talajs/ui/components/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { Bot, Sparkles } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { useAction, useList, useResource } from '@/lib/queries'
import { useTenant } from '@/lib/session'

const STATUS: Record<
  Proposal['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  PENDING: { label: 'Waiting', variant: 'default' },
  APPROVED: { label: 'Approved', variant: 'secondary' },
  APPLIED: { label: 'Applied', variant: 'secondary' },
  DISCARDED: { label: 'Discarded', variant: 'outline' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  EXPIRED: { label: 'Expired', variant: 'outline' },
}

const when = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(iso),
      )
    : '—'

const LABELS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  priceMinor: 'Price',
  priceDeltaMinor: 'Price change',
  minSelect: 'Minimum choices',
  maxSelect: 'Maximum choices',
  modifierGroupIds: 'Modifier groups',
  categoryIds: 'Categories',
  taxRateId: 'Tax rate',
  stockLevelId: 'Stock level',
  sortOrder: 'Order',
  parentId: 'Parent category',
  onHand: 'On hand',
  archived: 'Archived',
  sku: 'SKU',
  unit: 'Unit',
  note: 'Note',
}

function show(field: string, value: unknown, currency: string) {
  if (value === null || value === undefined) return '—'
  if ((field === 'priceMinor' || field === 'priceDeltaMinor') && typeof value === 'number') {
    return formatMoney(value, currency)
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

/** The owner's choice: may the person confirm assistant changes in the chat, or only here? */
function ApprovalSetting() {
  const tenant = useResource<Tenant>('')
  const save = useAction(
    (adminOnly: boolean, { api, tenant }) =>
      api.patch(tenant.path(''), { writeApproval: adminOnly ? 'ADMIN' : 'CHAT' }),
    { success: 'Saved' },
  )
  if (!tenant.data) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-3">
          <Switch
            checked={tenant.data.writeApproval === 'ADMIN'}
            onCheckedChange={(v) => save.mutate(v)}
            aria-label="Require approval in Tala"
          />
          Require approval in Tala
        </CardTitle>
        <CardDescription>
          Off: the assistant shows each change and applies it once the person says yes in the chat.
          On: they must also press Approve here, signed in, before it can apply. That's the one
          setting that doesn't depend on the assistant or the app behaving.
        </CardDescription>
      </CardHeader>
    </Card>
  )
}

export function Proposals() {
  const tenant = useTenant()
  const list = useList<Proposal>('/proposals')
  return (
    <>
      <PageHeader
        title="Assistant changes"
        description="Changes you've asked an assistant (such as Claude) to make, waiting for you or done."
      />
      <PageBody className="max-w-4xl">
        {tenant.role === 'OWNER' && <ApprovalSetting />}
        {list.isPending ? (
          <Loading />
        ) : list.error ? (
          <ErrorState error={list.error} retry={() => list.refetch()} />
        ) : list.items.length === 0 ? (
          <EmptyState
            icon={<Bot />}
            title="No changes yet"
            description="Connect Claude under Your account, then ask it to suggest a change."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Change</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Proposed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.items.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link to={p.id} className="font-medium underline-offset-4 hover:underline">
                      {p.summary}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS[p.status].variant}>{STATUS[p.status].label}</Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {when(p.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PageBody>
    </>
  )
}

export function ProposalDetail() {
  const { proposalId = '' } = useParams()
  const { currency } = useTenant()
  const navigate = useNavigate()
  const proposal = useResource<Proposal>(`/proposals/${proposalId}`)
  const approve = useAction(
    (_: void, { api, tenant }) => api.post(tenant.path(`/proposals/${proposalId}/approve`)),
    { success: 'Approved. Tell the assistant to go ahead.' },
  )
  const discard = useAction(
    (_: void, { api, tenant }) => api.post(tenant.path(`/proposals/${proposalId}/discard`)),
    { success: 'Discarded', onSuccess: () => navigate('..', { relative: 'path' }) },
  )
  if (proposal.isPending) return <Loading />
  if (proposal.error) return <ErrorState error={proposal.error} />
  const p = proposal.data
  const open = p.status === 'PENDING' || p.status === 'APPROVED'
  return (
    <>
      <PageHeader
        title={p.summary}
        description={`Proposed ${when(p.createdAt)}${open ? ` · expires ${when(p.expiresAt)}` : ''}`}
        actions={<Badge variant={STATUS[p.status].variant}>{STATUS[p.status].label}</Badge>}
      />
      <PageBody className="max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4" /> What changes
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Field</TableHead>
                  <TableHead>Now</TableHead>
                  <TableHead>After</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.diff.map((d) => (
                  <TableRow key={d.field}>
                    <TableCell className="font-medium">{LABELS[d.field] ?? d.field}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {show(d.field, d.before, currency)}
                    </TableCell>
                    <TableCell>{show(d.field, d.after, currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        {p.error && <p className="text-sm text-destructive">{p.error}</p>}
        {p.status === 'PENDING' && (
          <div className="flex gap-2">
            {p.approvalRequired && (
              <Button onClick={() => approve.mutate()} disabled={approve.isPending}>
                Approve
              </Button>
            )}
            <Button variant="outline" onClick={() => discard.mutate()} disabled={discard.isPending}>
              Discard
            </Button>
          </div>
        )}
        {p.status === 'PENDING' && !p.approvalRequired && (
          <p className="text-sm text-muted-foreground">
            This business lets you confirm changes in the chat: tell the assistant yes or no there.
          </p>
        )}
        {p.status === 'APPROVED' && (
          <p className="text-sm text-muted-foreground">
            Approved. The assistant can apply it until it expires.
          </p>
        )}
      </PageBody>
    </>
  )
}
