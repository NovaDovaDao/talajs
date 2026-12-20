import type { Channel, Item, SalesReport, Store } from '@talajs/contracts'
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
import { money } from '@/lib/format'
import { useAction, useAll, useResource } from '@/lib/queries'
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
  const [displayName, setDisplayName] = useState('')
  const [siteUrl, setSiteUrl] = useState('')
  const [logoUrl, setLogoUrl] = useState('')
  const [accent, setAccent] = useState('')
  const [accentText, setAccentText] = useState('')
  const [logoCircle, setLogoCircle] = useState(false)
  const urlOk = (value: string, https: boolean) =>
    value.trim() === '' || (https ? /^https:\/\/\S+$/ : /^https?:\/\/\S+$/).test(value.trim())
  const colorOk = (value: string) => value === '' || /^#[0-9a-fA-F]{6}$/.test(value)
  const brandingOk =
    urlOk(siteUrl, false) && urlOk(logoUrl, true) && colorOk(accent) && colorOk(accentText)
  const save = useAction(
    (_: void, { api, tenant }) => {
      const theme = {
        ...channel?.theme,
        accent: accent || undefined,
        accentText: accentText || undefined,
        logoShape: logoCircle ? ('circle' as const) : undefined,
      }
      const body = {
        name: name.trim(),
        allItems,
        itemIds: [...chosen],
        displayName: displayName.trim() || null,
        siteUrl: siteUrl.trim() || null,
        logoUrl: logoUrl.trim() || null,
        theme: Object.fromEntries(Object.entries(theme).filter(([, v]) => v !== undefined)),
      }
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
        setDisplayName(channel?.displayName ?? '')
        setSiteUrl(channel?.siteUrl ?? '')
        setLogoUrl(channel?.logoUrl ?? '')
        setAccent(channel?.theme.accent ?? '')
        setAccentText(channel?.theme.accentText ?? '')
        setLogoCircle(channel?.theme.logoShape === 'circle')
      }}
      pending={save.isPending}
      disabled={name.trim() === '' || (!allItems && chosen.size === 0) || !brandingOk}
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
      <fieldset className="flex flex-col gap-4 border-t pt-4">
        <legend className="pr-2 text-sm font-medium">What customers see</legend>
        <Field>
          <FieldLabel htmlFor="channel-display">Shop name</FieldLabel>
          <Input
            id="channel-display"
            value={displayName}
            placeholder="Your business's name"
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <FieldDescription>
            The shop's title, shown alone. Left empty, the title is your business's name, followed
            by the store's name when you have more than one store.
          </FieldDescription>
        </Field>
        <Field data-invalid={!urlOk(siteUrl, false) || undefined}>
          <FieldLabel htmlFor="channel-site">Website</FieldLabel>
          <Input
            id="channel-site"
            value={siteUrl}
            placeholder="https://partner.example/cafe"
            onChange={(e) => setSiteUrl(e.target.value)}
          />
          <FieldDescription>
            Where the shop is embedded. Sign-in emails link back to it.
          </FieldDescription>
        </Field>
        <Field data-invalid={!urlOk(logoUrl, true) || undefined}>
          <FieldLabel htmlFor="channel-logo">Logo address</FieldLabel>
          <Input
            id="channel-logo"
            value={logoUrl}
            placeholder="https://partner.example/logo.png"
            onChange={(e) => setLogoUrl(e.target.value)}
          />
          <FieldDescription>
            A square picture, at an https:// address. It's shown whole, with space around it, on the
            button color.
          </FieldDescription>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={logoCircle} onCheckedChange={setLogoCircle} /> The logo fills the circle
          (for a logo made to be cropped round)
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <ColorField
            id="channel-accent"
            label="Button color"
            value={accent}
            onChange={setAccent}
          />
          <ColorField
            id="channel-accent-text"
            label="Text on buttons"
            value={accentText}
            onChange={setAccentText}
          />
        </div>
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span
            aria-hidden="true"
            className="flex size-12 items-center justify-center overflow-hidden rounded-full shadow"
            style={{ background: accent || '#1f2937', color: accentText || '#ffffff' }}
          >
            {logoUrl && urlOk(logoUrl, true) ? (
              <img
                src={logoUrl}
                alt=""
                className={
                  logoCircle ? 'size-full object-cover' : 'size-full object-contain p-[18%]'
                }
              />
            ) : (
              <ShoppingBag className="size-5" />
            )}
          </span>
          The shopping bag on the website.
        </div>
      </fieldset>
    </FormDialog>
  )
}

function ColorField({
  id,
  label,
  value,
  onChange,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const ok = value === '' || /^#[0-9a-fA-F]{6}$/.test(value)
  return (
    <Field data-invalid={!ok || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <input
          type="color"
          aria-label={`${label}, picker`}
          className="h-9 w-10 shrink-0 cursor-pointer rounded-md border bg-transparent p-1"
          value={ok && value ? value : '#1f2937'}
          onChange={(e) => onChange(e.target.value)}
        />
        <Input
          id={id}
          value={value}
          placeholder="Default"
          aria-invalid={!ok || undefined}
          onChange={(e) => onChange(e.target.value.trim())}
        />
      </div>
    </Field>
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
        {canEdit && channels.data && channels.data.length > 0 && stores.data && (
          <ChannelSales stores={stores.data.filter((s) => !s.archivedAt)} />
        )}
      </PageBody>
    </>
  )
}

/** Sales by channel over the last 30 days, at one store. */
function ChannelSales({ stores }: { stores: Store[] }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '')
  const store = stores.find((s) => s.id === storeId)
  const day = (offset: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: store?.timezone ?? 'UTC' }).format(
      new Date(Date.now() - offset * 86_400_000),
    )
  const report = useResource<SalesReport>(store ? '/reports/sales' : null, {
    storeId,
    from: day(29),
    to: day(0),
    groupBy: 'channel',
  })
  return (
    <section className="mt-8 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">Sales by channel</h2>
        <span className="text-sm text-muted-foreground">Last 30 days, completed orders</span>
        {stores.length > 1 && (
          <Select value={storeId} onValueChange={setStoreId}>
            <SelectTrigger className="ml-auto w-48" aria-label="Store">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {stores.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {report.isPending ? (
        <Loading />
      ) : report.error ? (
        <ErrorState error={report.error} retry={() => report.refetch()} />
      ) : report.data.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sales yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Sold on</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Tips</TableHead>
              <TableHead className="text-right">Sales</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.data.rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell className="font-medium">{r.label}</TableCell>
                <TableCell className="text-right tabular-nums">{r.orders ?? 0}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(r.tipMinor ?? 0, report.data.currency)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(r.amountMinor, report.data.currency)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  )
}
