import { invoiceReference } from '@/features/invoices/lib/invoice-reference'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { NotificationDraft, NotificationKind } from './types'
import { recipientName } from './lib/recipient-name'
import { OtherNumberForm } from './other-number-form'
import { useAddNotificationRecipient } from './hooks/use-add-notification-recipient'
import { usePrepareNotification } from './hooks/use-prepare-notification'
import { useSelectNotificationRecipients } from './hooks/use-select-notification-recipients'
import { useSendNotification } from './hooks/use-send-notification'
import { useDiscardNotificationPreview } from './hooks/use-discard-notification-preview'
import { useNotificationDocument } from './hooks/use-notification-document'

interface Props {
  repairId?: string
  invoiceId: string | null
  kind: NotificationKind
  onClose: () => void
  resendOf?: string
}

export function NotificationDialog(props: Props) {
  return props.invoiceId ? (
    <Preview
      key={`${props.invoiceId}:${props.kind}:${props.repairId ?? ''}:${props.resendOf ?? ''}`}
      {...props}
      invoiceId={props.invoiceId}
    />
  ) : null
}

function Preview({
  invoiceId,
  kind,
  onClose,
  resendOf,
  repairId,
}: Props & { invoiceId: string }) {
  const { mutate: discard } = useDiscardNotificationPreview()
  const selection = useSelectNotificationRecipients()
  const addRecipient = useAddNotificationRecipient()
  const send = useSendNotification()
  const [numberPending, setNumberPending] = useState(false)
  const [requestId] = useState(() => crypto.randomUUID())
  const [draft, setDraft] = useState<NotificationDraft | null>(null)
  const active = useRef(false)
  const currentDraft = useRef<NotificationDraft | null>(null)
  const updateDraft = (value: NotificationDraft) => {
    currentDraft.current = value
    setDraft(value)
  }
  const [attachmentPreview, setAttachmentPreview] = useState<{
    artifactId: string
    url: string
  } | null>(null)
  const attachmentUrl =
    attachmentPreview?.artifactId === draft?.artifactId
      ? (attachmentPreview?.url ?? null)
      : null
  const [problem, setProblem] = useState('')
  const {
    mutate: prepare,
    isPending: preparing,
    error: prepareError,
  } = usePrepareNotification((value) => {
    if (!active.current) {
      discard(value.id)
      return
    }
    if (currentDraft.current && currentDraft.current.id !== value.id)
      discard(currentDraft.current.id)
    updateDraft(value)
    setProblem('')
  })
  useEffect(() => {
    active.current = true
    prepare({ invoiceId, kind, requestId, resendOf, repairId })
    return () => {
      active.current = false
      if (currentDraft.current) discard(currentDraft.current.id)
    }
  }, [prepare, discard, invoiceId, kind, requestId, resendOf, repairId])
  const attachment = useNotificationDocument(draft?.artifactId)
  const isReadyCard = draft?.kind === 'invoice_ready'
  const partial = draft?.snapshot.partialReadiness
  useEffect(() => {
    if (!attachment.data) {
      setAttachmentPreview(null)
      return
    }
    const url = URL.createObjectURL(attachment.data)
    setAttachmentPreview({ artifactId: draft?.artifactId ?? '', url })
    return () => URL.revokeObjectURL(url)
  }, [attachment.data, draft?.artifactId])
  const handlePreviewError = (error: Error) => {
    setProblem(error.message)
    if ('status' in error && (error.status === 409 || error.status === 404))
      setDraft((value) => (value ? { ...value, state: 'stale' } : value))
  }
  const changingRecipients = selection.isPending || addRecipient.isPending
  const close = () => {
    if (send.isPending || changingRecipients) return
    active.current = false
    if (draft) discard(draft.id)
    onClose()
  }
  const selectedCount = draft?.recipients.filter((r) => r.selected).length ?? 0
  const recipientsDisabled =
    preparing ||
    changingRecipients ||
    send.isPending ||
    draft?.state !== 'draft'
  const ready =
    draft &&
    (!repairId || draft.snapshot.repairId === repairId) &&
    (!draft.artifactId || attachmentUrl) &&
    draft.state === 'draft'
  const title =
    kind === 'invoice_updated'
      ? 'Invoice saved. Send the updated invoice?'
      : kind === 'invoice_ready'
        ? repairId || draft?.snapshot.repairId
          ? 'Repair ready for pickup — notify customer'
          : partial
            ? 'Some orders ready for pickup — notify customers'
            : 'Ready for pickup — notify customers'
        : kind === 'invoice_created'
          ? 'Invoice saved — preview WhatsApp notification'
          : 'Resend invoice via WhatsApp'
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Review the recipients, message, and any attachment before sending.
          </DialogDescription>
        </DialogHeader>
        {preparing && (
          <p role="status">
            Preparing the preview…{' '}
            {repairId ? 'The repair status' : 'Your invoice'} is saved.
          </p>
        )}
        {prepareError && (
          <p role="alert" className="text-destructive">
            {repairId ? 'The repair status' : 'The invoice'} is saved, but the
            preview could not be prepared: {prepareError.message}
          </p>
        )}
        {draft && (
          <div className="space-y-4">
            {repairId && draft.snapshot.repairId !== repairId && (
              <p role="alert" className="text-destructive">
                This preview does not match the selected repair. Refresh it
                before sending.
              </p>
            )}
            {partial && (
              <p
                role="note"
                className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
              >
                {partial.readyOrderCount} of{' '}
                {partial.readyOrderCount + partial.pendingOrderCount} orders are
                ready. This message and its card cover only the ready garments.
                You will be asked to notify again once the rest are ready.
              </p>
            )}
            <p className="text-sm font-medium">
              {invoiceReference(
                draft.snapshot.invoiceKind,
                draft.snapshot.invoiceNumber,
              )}{' '}
              · {selectedCount} unique mobile
              {selectedCount === 1 ? '' : 's'} selected
            </p>
            <fieldset
              className="space-y-2 rounded-lg border p-3"
              disabled={recipientsDisabled}
            >
              <legend className="px-1 text-sm font-semibold">Recipients</legend>
              {draft.recipients.map((recipient) => (
                <label
                  key={recipient.normalizedMobile}
                  className="flex items-start gap-2 text-sm"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={recipient.selected}
                    disabled={recipientsDisabled}
                    onCheckedChange={(checked) => {
                      const mobiles = draft.recipients
                        .filter((r) =>
                          r.normalizedMobile === recipient.normalizedMobile
                            ? checked
                            : r.selected,
                        )
                        .map((r) => r.normalizedMobile)
                      selection.mutate(
                        {
                          id: draft.id,
                          previewVersion: draft.previewVersion,
                          selectedMobiles: mobiles,
                        },
                        { onSuccess: updateDraft, onError: handlePreviewError },
                      )
                    }}
                  />
                  <span>
                    {recipientName(recipient)} —{' '}
                    <span dir="ltr">{recipient.normalizedMobile}</span>
                  </span>
                </label>
              ))}
              {draft.recipients.length === 0 && (
                <p>No valid mobile numbers are available for this invoice.</p>
              )}
            </fieldset>
            {draft.state !== 'approved' && (
              <OtherNumberForm
                disabled={recipientsDisabled}
                onPendingChange={setNumberPending}
                onAdd={async (mobile) => {
                  try {
                    updateDraft(
                      await addRecipient.mutateAsync({
                        id: draft.id,
                        previewVersion: draft.previewVersion,
                        mobile,
                      }),
                    )
                    setProblem('')
                    return true
                  } catch (error) {
                    handlePreviewError(error as Error)
                    return false
                  }
                }}
              />
            )}
            {draft.snapshot.exclusions.length > 0 && (
              <div className="rounded-lg border p-3 text-sm">
                <p className="font-semibold">Excluded recipients</p>
                {draft.snapshot.exclusions.map((entry, index) => (
                  <p key={index}>
                    {entry.customers.map((c) => c.name).join(', ')}:{' '}
                    {entry.excludedReason}
                  </p>
                ))}
              </div>
            )}
            <div className="rounded-lg border bg-muted/30 p-3">
              <p className="mb-2 text-xs text-muted-foreground">
                Message · {draft.snapshot.language}
              </p>
              <p dir="auto" className="whitespace-pre-wrap text-sm">
                {draft.snapshot.body}
              </p>
            </div>
            {draft.artifactId && (
              <div className="space-y-2">
                {attachment.isLoading && (
                  <p>
                    {isReadyCard
                      ? 'Loading the order ready card…'
                      : 'Loading the invoice PDF…'}
                  </p>
                )}
                {attachment.isError && (
                  <p role="alert" className="text-destructive">
                    {isReadyCard
                      ? 'Could not load the approved ready card. Refresh the preview to try again.'
                      : 'Could not load the approved PDF. Refresh the preview to try again.'}
                  </p>
                )}
                {attachmentUrl &&
                  (isReadyCard ? (
                    <>
                      <img
                        src={attachmentUrl}
                        alt="Order ready card"
                        className="mx-auto max-h-96 w-auto rounded border"
                      />
                      <a
                        href={attachmentUrl}
                        download="ready-card.jpg"
                        className="text-sm underline"
                      >
                        Open or download the ready card
                      </a>
                    </>
                  ) : (
                    <>
                      <iframe
                        title="Invoice PDF preview"
                        src={attachmentUrl}
                        className="h-96 w-full rounded border"
                      />
                      <a
                        href={attachmentUrl}
                        download={`${invoiceReference(draft.snapshot.invoiceKind, draft.snapshot.invoiceNumber)}.pdf`}
                        className="text-sm underline"
                      >
                        Open or download the full PDF
                      </a>
                    </>
                  ))}
              </div>
            )}
            {!draft.canSend && (
              <p className="text-sm text-muted-foreground">
                WhatsApp delivery is currently disabled or unconfigured. Your
                invoice is saved.
              </p>
            )}
            {draft.state === 'approved' && (
              <p role="status">
                This notification is queued or has already been submitted. Check
                notification history for delivery status.
              </p>
            )}
            {draft.state === 'stale' && (
              <p role="alert">
                This preview is out of date. Refresh before sending.
              </p>
            )}
          </div>
        )}
        {problem && (
          <p
            role="alert"
            className="whitespace-pre-wrap text-sm text-destructive"
          >
            {problem}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={close}
            disabled={send.isPending || changingRecipients}
          >
            {draft?.state === 'approved' ? 'Close' : 'Not now'}
          </Button>
          {(prepareError ||
            problem ||
            draft?.state === 'stale' ||
            (draft && repairId && draft.snapshot.repairId !== repairId) ||
            attachment.isError) && (
            <Button
              variant="outline"
              disabled={preparing || changingRecipients || send.isPending}
              onClick={() => {
                setProblem('')
                if (draft?.artifactId) void attachment.refetch()
                prepare({ invoiceId, kind, requestId, resendOf, repairId })
              }}
            >
              Refresh preview
            </Button>
          )}
          <Button
            disabled={
              !ready ||
              !draft.canSend ||
              selectedCount === 0 ||
              preparing ||
              changingRecipients ||
              numberPending ||
              send.isPending
            }
            onClick={() => {
              if (!draft) return
              send.mutate(
                {
                  id: draft.id,
                  invoiceId,
                  previewVersion: draft.previewVersion,
                  selectedMobiles: draft.recipients
                    .filter((r) => r.selected)
                    .map((r) => r.normalizedMobile),
                },
                {
                  onSuccess: (value) => {
                    updateDraft(value)
                    toast.success(
                      'Notification queued. Delivery status is shown in notification history.',
                    )
                  },
                  onError: handlePreviewError,
                },
              )
            }}
          >
            {send.isPending
              ? 'Queuing…'
              : kind === 'invoice_updated'
                ? 'Send updated invoice'
                : 'Send via WhatsApp'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
