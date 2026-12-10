import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@talajs/ui/components/dialog'
import type { NavGroup } from '@/lib/nav'
import { MOD } from '@/lib/shortcuts'
import { Kbd } from './kbd'

function Row({ keys, label }: { keys: string[]; label: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1 text-sm">
      <span>{label}</span>
      <span className="flex items-center gap-1">
        {keys.map((k, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: keys repeat ("g", "g")
          <Kbd key={i}>{k}</Kbd>
        ))}
      </span>
    </div>
  )
}

/** Every keyboard shortcut, from `?`. */
export function ShortcutsDialog({
  open,
  onOpenChange,
  nav,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  nav: NavGroup[]
}) {
  const pages = nav.flatMap((g) => g.items).filter((i) => i.key)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>They don't fire while you're typing in a field.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div>
            <h3 className="mb-1 text-xs font-medium text-muted-foreground uppercase">Anywhere</h3>
            <Row keys={[MOD, 'K']} label="Search and go anywhere" />
            <Row keys={['/']} label="Search this page" />
            <Row keys={[MOD, 'B']} label="Show or hide the sidebar" />
            <Row keys={['?']} label="This list" />
          </div>
          {pages.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-muted-foreground uppercase">Go to</h3>
              {pages.map((p) => (
                <Row key={p.to} keys={['G', (p.key ?? '').toUpperCase()]} label={p.label} />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
