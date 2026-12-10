import { Button } from '@talajs/ui/components/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@talajs/ui/components/dialog'
import { FieldGroup } from '@talajs/ui/components/field'
import { Spinner } from '@talajs/ui/components/spinner'
import { type FormEvent, type ReactNode, useState } from 'react'

/**
 * A dialog with a form. `onSubmit` resolves to `true` to close (e.g. after a successful save).
 * `onOpen` resets the form's state each time it opens.
 */
export function FormDialog({
  trigger,
  title,
  description,
  submitLabel = 'Save',
  onOpen,
  onSubmit,
  pending = false,
  disabled = false,
  children,
  open: controlledOpen,
  onOpenChange,
  className = '',
}: {
  trigger?: ReactNode
  title: string
  description?: ReactNode
  submitLabel?: string
  onOpen?: () => void
  onSubmit: () => Promise<boolean> | boolean
  pending?: boolean
  disabled?: boolean
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Extra classes for the dialog, e.g. a wider `sm:max-w-2xl`. */
  className?: string
}) {
  const [uncontrolled, setUncontrolled] = useState(false)
  const open = controlledOpen ?? uncontrolled
  const setOpen = (next: boolean) => {
    if (next) onOpen?.()
    onOpenChange?.(next)
    setUncontrolled(next)
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (await onSubmit()) setOpen(false)
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      {/* Tall forms scroll between a fixed header and footer, within the viewport. */}
      <DialogContent
        className={`flex max-h-[min(90svh,56rem)] flex-col gap-0 overflow-hidden p-0 ${className}`}
      >
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader className="p-4 pr-12">
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
            <FieldGroup>{children}</FieldGroup>
          </div>
          <DialogFooter className="mx-0 mb-0 shrink-0">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending || disabled}>
              {pending && <Spinner />} {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
