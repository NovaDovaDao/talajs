import type { FiscalDocument } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@talajs/ui/components/field'
import { Input } from '@talajs/ui/components/input'
import { Textarea } from '@talajs/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@talajs/ui/components/toggle-group'
import { ClipboardCheck, Download } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { FormDialog } from '@/components/form-dialog'
import { useAction } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

/** Save a download from the API (a zip or a file) under the name the server gives it. */
export function useDownload() {
  const { api } = useApp()
  const tenant = useTenant()
  return async (path: string, query: Record<string, string> = {}) => {
    try {
      const { blob, filename } = await api.download(tenant.path(path), query)
      const href = URL.createObjectURL(blob)
      Object.assign(document.createElement('a'), { href, download: filename }).click()
      URL.revokeObjectURL(href)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }
}

/** Download a document's files to send by hand. */
export function DownloadButton({
  doc,
  size = 'sm',
}: {
  doc: FiscalDocument
  size?: 'sm' | 'default'
}) {
  const download = useDownload()
  return (
    <Button
      size={size}
      variant="outline"
      onClick={(e) => {
        e.stopPropagation()
        void download(`/fiscal-documents/${doc.id}/download`)
      }}
    >
      <Download /> Download
    </Button>
  )
}

/**
 * Record what the authority answered for a document sent by hand: paste its answer, or type
 * the stamp, or say it was rejected and why.
 */
export function RecordResultDialog({ doc }: { doc: FiscalDocument }) {
  const [outcome, setOutcome] = useState<'answer' | 'stamp' | 'rejected'>('answer')
  const [text, setText] = useState('')
  const record = useAction(
    (_: void, { api, tenant }) => {
      let body: Record<string, unknown>
      if (outcome === 'answer') {
        try {
          body = { response: JSON.parse(text) }
        } catch {
          throw new Error("That isn't JSON: paste the authority's whole answer")
        }
      } else if (outcome === 'stamp') body = { stamp: text.trim() }
      else body = { rejected: true, message: text.trim() }
      return api.post<FiscalDocument>(tenant.path(`/fiscal-documents/${doc.id}/result`), body)
    },
    { success: (d) => (d.status === 'ACCEPTED' ? 'Recorded as accepted' : 'Recorded as rejected') },
  )
  return (
    <FormDialog
      trigger={
        <Button size="sm" onClick={(e) => e.stopPropagation()}>
          <ClipboardCheck /> Record result
        </Button>
      }
      title={`Record the result: ${doc.number ?? doc.externalId}`}
      description="After sending it to the tax authority yourself."
      onOpen={() => {
        setOutcome('answer')
        setText('')
      }}
      pending={record.isPending}
      onSubmit={() =>
        record
          .mutateAsync()
          .then(() => true)
          .catch(() => false)
      }
    >
      <ToggleGroup
        type="single"
        variant="outline"
        value={outcome}
        onValueChange={(v) => v && setOutcome(v as typeof outcome)}
      >
        <ToggleGroupItem value="answer">Paste the answer</ToggleGroupItem>
        <ToggleGroupItem value="stamp">Accepted</ToggleGroupItem>
        <ToggleGroupItem value="rejected">Rejected</ToggleGroupItem>
      </ToggleGroup>
      {outcome === 'answer' && (
        <Field>
          <FieldLabel htmlFor="rr-answer">The authority's answer (JSON)</FieldLabel>
          <Textarea
            id="rr-answer"
            rows={8}
            className="font-mono text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <FieldDescription>
            Accepted or rejected, it's read from the answer, with the stamp or the reasons.
          </FieldDescription>
        </Field>
      )}
      {outcome === 'stamp' && (
        <Field>
          <FieldLabel htmlFor="rr-stamp">Its stamp (sello de recepción)</FieldLabel>
          <Input id="rr-stamp" value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
      )}
      {outcome === 'rejected' && (
        <Field>
          <FieldLabel htmlFor="rr-why">Why it was rejected</FieldLabel>
          <Textarea id="rr-why" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          <FieldDescription>It goes to the review queue, to fix and send again.</FieldDescription>
        </Field>
      )}
    </FormDialog>
  )
}
