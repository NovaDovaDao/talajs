import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@talajs/ui/components/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@talajs/ui/components/sheet'
import type { ReactNode } from 'react'
import { NOT_PHONE, useMedia } from '../hooks/use-media'

/**
 * A modal that suits the screen: a sheet from the bottom on phones (thumbs reach it, and the
 * footer stays visible above the keyboard area), a centred dialog on anything wider. The body
 * scrolls; the footer never does.
 */
export function Panel({
  open = true,
  onOpenChange,
  title,
  description,
  footer,
  children,
  className = '',
}: {
  open?: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  footer?: ReactNode
  children: ReactNode
  className?: string
}) {
  const wide = useMedia(NOT_PHONE)
  const body = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>
      {footer && <div className="border-t bg-popover p-4">{footer}</div>}
    </>
  )
  if (wide) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={`flex max-h-[90svh] flex-col gap-0 p-0 sm:max-w-lg ${className}`}>
          <div className="p-4 pr-12">
            <DialogTitle className="text-lg">{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </div>
          {body}
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className={`max-h-[92svh] gap-0 rounded-t-2xl p-0 ${className}`}>
        <div className="p-4 pr-12">
          <SheetTitle className="text-lg">{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </div>
        {body}
      </SheetContent>
    </Sheet>
  )
}
