import type { Channel, Item, Store } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Checkbox } from '@talajs/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@talajs/ui/components/select'
import { Switch } from '@talajs/ui/components/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@talajs/ui/components/table'
import { Code, Copy, Pencil, Plus, RefreshCw, ShoppingBag } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { ArchiveButton, ArchivedBadge } from '@/components/archive'
import { Confirm } from '@/components/confirm'
import { FormDialog } from '@/components/form-dialog'
import { PageBody, PageHeader } from '@/components/page'
import { EmptyState, ErrorState, Loading } from '@/components/states'
import { useAction, useAll } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

const copy = (text: string, what: string) =>
  navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`))

function ChannelDialog({
  channel,
  items,
  trigger,
}: {
  channel?: Channel
  items: Item[]
  trigger: React.ReactNode
}) {
  const [name, setName] = useState('')
  const [allItems, setAllItems] = useState(false)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const save = useAction(
    (_: void, { api, tenant }) => {
      const body = { name: name.trim(), allItems, itemIds: [...chosen] }
      return channel
        ? api.patch(tenant.path(`/channels/${channel.id}`), body)
        : api.post(tenant.path('/channels'), body)
    },
    { success: channel ? 'Channel saved' : 'Channel added' },
  )
  const shown = items.filter(
    (i) => !i.archivedAt && i.name.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const toggle = (id: string, on: boolean) =>
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  return (
    <FormDialog
      trigger={trigger}
      title={channel ? 'Edit channel' : 'New channel'}
      description="Where items are sold besides the register, like your website. Each channel has its own key."
      onOpen={() => {
        setName(channel?.name ?? 'Website')
        setAllItems(channel?.allItems ?? false)
        setChosen(new Set(channel?.itemIds ?? []))
        setFilter('')
      }}
      pending={save.isPending}
      disabled={name.trim() === '' || (!allItems && chosen.size === 0)}
      onSubmit={async () =>
        await save
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <Field>
        <FieldLabel htmlFor="channel-name">Name</FieldLabel>
        <Input id="channel-name" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={allItems} onCheckedChange={setAllItems} /> Every item the store sells
      </label>
      {!allItems && (
        <Field>
          <FieldLabel htmlFor="channel-items">Items sold here ({chosen.size})</FieldLabel>
          <Input
            id="channel-items"
            placeholder="Filter items"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="max-h-64 overflow-y-auto rounded-md border p-2">
            {shown.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">No items match.</p>
            ) : (
              shown.map((i) => (
                <label key={i.id} className="flex items-center gap-2 rounded px-1 py-1.5 text-sm">
                  <Checkbox
                    checked={chosen.has(i.id)}
                    onCheckedChange={(v) => toggle(i.id, v === true)}
                  />
                  {i.name}
                </label>
              ))
            )}
          </div>
          <FieldDescription>Items off at a store aren't offered there either.</FieldDescription>
        </Field>
      )}
    </FormDialog>
  )
}

function EmbedDialog({ channel, stores }: { channel: Channel; stores: Store[] }) {
  const { config } = useApp()
  const live = stores.filter((s) => !s.archivedAt)
  const [storeSlug, setStoreSlug] = useState(live[0]?.slug ?? '')
  const api = new URL(config.apiBase, document.baseURI).href.replace(/\/$/, '')
  const script = new URL('/shop/shop.js', window.location.origin).href
  const snippet = `<script type="module" src="${script}"></script>\n<tala-shop key="${channel.publishableKey}" store="${storeSlug}" api="${api}"></tala-shop>`
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="ghost">
          <Code /> Embed
        </Button>
      }
      title={`Embed “${channel.name}” on a website`}
      description="Paste this before </body> on your site. A shopping bag appears in the corner."
      submitLabel="Copy snippet"
      onSubmit={async () => {
        await copy(snippet, 'Snippet')
        return true
      }}
    >
      {live.length > 1 && (
        <Field>
          <FieldLabel>Store</FieldLabel>
          <Select value={storeSlug} onValueChange={setStoreSlug}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {live.map((s) => (
                <SelectItem key={s.id} value={s.slug}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-all">
        {snippet}
      </pre>
      <p className="text-xs text-muted-foreground">
        The script is served where your Worker mounts <code>serveShop</code> (here,{' '}
        <code>/shop</code>). Turn on online orders and set the hours on the store's page.
      </p>
    </FormDialog>
  )
}

export function Channels() {
  const tenant = useTenant()
  const [showArchived, setShowArchived] = useState(false)
  const channels = useAll<Channel>('/channels', { includeArchived: showArchived })
  const items = useAll<Item>('/items')
  const stores = useAll<Store>('/stores')
  const canEdit = tenant.can('MANAGER')
  const rotate = useAction(
    (id: string, { api, tenant }) => api.post(tenant.path(`/channels/${id}/rotate-key`), {}),
    { success: 'New key made. Update the websites that use this channel.' },
  )
  return (
    <>
      <PageHeader
        title="Online channels"
        description="Sell some items online, like on your website. Paid orders show up on the register."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived
            </label>
            {canEdit && items.data && (
              <ChannelDialog
                items={items.data}
                trigger={
                  <Button>
                    <Plus /> New channel
                  </Button>
                }
              />
            )}
          </>
        }
      />
      <PageBody>
        {channels.isPending || items.isPending || stores.isPending ? (
          <Loading />
        ) : channels.error || items.error || stores.error ? (
          <ErrorState
            error={channels.error ?? items.error ?? stores.error}
            retry={() => channels.refetch()}
          />
        ) : channels.data.length === 0 ? (
          <EmptyState
            icon={<ShoppingBag />}
            title="No online channels"
            description="Add one to take orders on your website, paid online and picked up at the counter."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Items</TableHead>
                <TableHead>Key</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {channels.data.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">
                    {c.name} <ArchivedBadge archivedAt={c.archivedAt} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {c.allItems
                      ? 'Every item'
                      : `${c.itemIds.length} item${c.itemIds.length === 1 ? '' : 's'}`}
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="font-mono text-xs"
                      onClick={() => copy(c.publishableKey, 'Key')}
                    >
                      {c.publishableKey.slice(0, 10)}… <Copy />
                    </Button>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {!c.archivedAt && <EmbedDialog channel={c} stores={stores.data} />}
                      {canEdit && (
                        <>
                          <ChannelDialog
                            channel={c}
                            items={items.data}
                            trigger={
                              <Button size="sm" variant="ghost">
                                <Pencil /> Edit
                              </Button>
                            }
                          />
                          <Confirm
                            title="Make a new key?"
                            description="The current key stops working at once. Websites using it stop taking orders until you paste the new snippet."
                            confirmLabel="Make a new key"
                            destructive
                            onConfirm={() => rotate.mutate(c.id)}
                            trigger={
                              <Button size="sm" variant="ghost">
                                <RefreshCw /> New key
                              </Button>
                            }
                          />
                          <ArchiveButton
                            path={`/channels/${c.id}`}
                            archivedAt={c.archivedAt}
                            noun="Channel"
                          />
                        </>
                      )}
                    </div>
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
