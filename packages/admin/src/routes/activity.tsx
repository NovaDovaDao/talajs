import type { AuditEntry, Membership } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { History } from 'lucide-react'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { useAll, useList } from '@/lib/queries'

const ACTION: Record<string, string> = {
  'invitation.created': 'Invited',
  'invitation.resent': 'Re-sent an invitation',
  'invitation.revoked': 'Withdrew an invitation',
  'invitation.accepted': 'Accepted an invitation',
  'membership.created': 'Added a member',
  'membership.updated': 'Changed a member',
  'membership.revoked': 'Removed a member',
  'pin.set': 'Set a register PIN',
  'pin.cleared': 'Cleared a register PIN',
  'pin.locked': 'Register locked after wrong PINs',
  'tenant.created': 'Created the business',
  'tenant.updated': 'Changed business settings',
  'proposal.created': 'Assistant proposed',
  'proposal.approved': 'Approved',
  'proposal.applied': 'Applied',
  'proposal.discarded': 'Discarded',
  'proposal.failed': 'Failed to apply',
  'connection.created': 'Connected an app',
  'connection.revoked': 'Disconnected an app',
  'payment_module.updated': 'Set up payments',
  'payment_module.disabled': 'Turned payments off',
  'payment_module.action': 'Payments action',
  'promotion.created': 'Added a promotion',
  'promotion.updated': 'Changed a promotion',
  'promotion.archived': 'Archived a promotion',
  'discount.added': 'Gave a discount',
  'discount.removed': 'Removed a discount',
  'item.availability': "Changed what's on sale",
  'price_change.created': 'Set new prices',
  'price_change.applied': 'Prices changed',
  'price_change.canceled': 'Canceled a price change',
  'day.closed': 'Closed the day',
}

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  )

function detail(e: AuditEntry) {
  const d = e.details as Record<string, unknown>
  if (typeof d.summary === 'string') return d.summary
  if (typeof d.reason === 'string') return d.code ? `${d.code}: ${d.reason}` : d.reason
  if (typeof d.name === 'string') return d.name
  if (typeof d.clientName === 'string') {
    return `${d.clientName}${typeof d.email === 'string' ? ` (${d.email})` : ''}`
  }
  if (typeof d.email === 'string') return d.email
  if (typeof d.role === 'string') return d.role.toLowerCase()
  return ''
}

/** Access changes and assistant changes in this business (managers and owners). */
export function Activity() {
  const log = useList<AuditEntry>('/audit-log')
  const members = useAll<Membership>('/memberships', { includeArchived: true })
  const who = new Map(
    (members.data ?? []).map((m) => [m.subject, m.displayName ?? m.email ?? m.subject]),
  )
  return (
    <>
      <PageHeader
        title="Activity"
        description="Team and access changes, discounts, promotions, what's on sale, and changes made through assistants such as Claude."
      />
      <PageBody>
        {log.isPending ? (
          <Loading />
        ) : log.error ? (
          <ErrorState error={log.error} retry={() => log.refetch()} />
        ) : log.items.length === 0 ? (
          <EmptyState icon={<History />} title="Nothing yet" />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>What</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {log.items.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {when(e.createdAt)}
                    </TableCell>
                    <TableCell>{who.get(e.actor) ?? e.actor}</TableCell>
                    <TableCell>
                      {ACTION[e.action] ?? e.action}
                      {(e.details as { clientId?: unknown }).clientId &&
                      !e.action.startsWith('connection.')
                        ? ' (via a connected app)'
                        : ''}
                    </TableCell>
                    <TableCell className="text-sm">{detail(e)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {log.hasNextPage && (
              <Button variant="outline" className="w-fit" onClick={() => log.fetchNextPage()}>
                Load more
              </Button>
            )}
          </>
        )}
      </PageBody>
    </>
  )
}
