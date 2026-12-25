import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { recipientName } from './lib/recipient-name'
import type { NotificationHistoryRow } from './types'
import { useNotificationDelivery } from './hooks/use-notification-delivery'
import { useNotificationSends } from './hooks/use-notification-sends'

function deliverySummary(row: NotificationHistoryRow) {
  return [
    [row.queuedCount, 'queued'],
    [row.acceptedCount, 'accepted'],
    [row.deliveredCount, 'delivered'],
    [row.failedCount, 'failed'],
    [row.uncertainCount, 'uncertain'],
    [row.cancelledCount, 'cancelled'],
  ]
    .filter(([count]) => Number(count) > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(' · ')
}

const kindLabels = {
  invoice_created: 'Invoice message',
  invoice_updated: 'Updated invoice message',
  manual_resend: 'Invoice message',
  invoice_ready: 'Ready for pickup notice',
}

/** A send that may not have reached the customer. */
export function hasDeliveryProblem(row: NotificationHistoryRow) {
  return row.failedCount > 0 || row.uncertainCount > 0
}

/**
 * The rows staff can act on: the newest invoice message, the newest pickup
 * notice, and the newest notice of each repair. Older versions are a record.
 * Expects rows newest first, as the API returns them.
 */
export function latestNotifications(rows: NotificationHistoryRow[]) {
  const latest = new Map<string, NotificationHistoryRow>()
  for (const row of rows) {
    const subject = row.repairId
      ? `repair:${row.repairId}`
      : row.kind === 'invoice_ready'
        ? 'ready'
        : 'invoice'
    if (!latest.has(subject)) latest.set(subject, row)
  }
  return latest
}

/** One WhatsApp message in an invoice's activity, with its delivery results. */
export function NotificationEntry({
  row,
  onResend,
}: {
  row: NotificationHistoryRow
  /** Offered on the latest message of its kind only. */
  onResend?: () => void
}) {
  return (
    <div className="text-sm">
      <span className="font-medium">
        {row.repairId ? 'Repair ready notice' : kindLabels[row.kind]}
      </span>{' '}
      <span
        className={cn(
          'text-muted-foreground',
          hasDeliveryProblem(row) && 'text-destructive',
        )}
      >
        {deliverySummary(row)}
      </span>
      {row.sendCount > 1 && (
        <span className="text-muted-foreground"> · {row.sendCount} sends</span>
      )}
      {onResend && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="ms-1 text-info"
          onClick={onResend}
        >
          Preview resend
        </Button>
      )}
      {row.state === 'stale' && (
        <p className="text-xs text-muted-foreground">
          Remaining deliveries cancelled after the invoice changed.
        </p>
      )}
      <VersionDeliveryDetails id={row.id} />
    </div>
  )
}

function VersionDeliveryDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const query = useNotificationSends(id, open)
  const sends = query.data ?? []
  return (
    <details
      className="mt-0.5 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-muted-foreground">
        Delivery details
      </summary>
      {query.isLoading && <p>Loading sends…</p>}
      {query.isError && <p>Could not load sends.</p>}
      {sends.map((send, index) => (
        <div key={send.id} className="mt-2 rounded border p-2">
          <p className="font-medium">Send {sends.length - index}</p>
          <p className="text-muted-foreground">
            {new Date(send.createdAt).toLocaleString()} ·{' '}
            {deliverySummary(send)}
          </p>
          <RecipientDeliveryDetails id={send.id} />
        </div>
      ))}
    </details>
  )
}

function RecipientDeliveryDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const query = useNotificationDelivery(id, open)
  return (
    <details
      className="mt-2"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-muted-foreground">
        Recipients
      </summary>
      {query.isLoading && <p>Loading delivery status…</p>}
      {query.isError && <p>Could not load delivery status.</p>}
      {query.data?.recipients
        .filter((recipient) => recipient.selected)
        .map((recipient) => (
          <div key={recipient.id} className="mt-2 rounded border p-2">
            <p>
              {recipientName(recipient)} ·{' '}
              <span dir="ltr">{recipient.normalizedMobile}</span> ·{' '}
              {recipient.status}
            </p>
            {recipient.errorMessage && (
              <p className="text-destructive">{recipient.errorMessage}</p>
            )}
          </div>
        ))}
    </details>
  )
}
