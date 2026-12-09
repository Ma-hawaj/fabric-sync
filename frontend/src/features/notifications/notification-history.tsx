import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { NotificationDialog } from './notification-dialog'
import type { NotificationHistoryRow } from './types'
import { useNotificationHistory } from './hooks/use-notification-history'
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
  invoice_created: 'Invoice',
  invoice_updated: 'Updated invoice',
  manual_resend: 'Invoice resend',
  invoice_ready: 'Ready for pickup',
  invoice_collected: 'Thank you for collecting',
}

export function NotificationHistory({ invoiceId }: { invoiceId: string }) {
  const [resend, setResend] = useState<NotificationHistoryRow | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const query = useNotificationHistory(invoiceId)
  const latestInvoice = query.data?.find(
    (row) =>
      row.kind !== 'invoice_ready' &&
      row.kind !== 'invoice_collected' &&
      !row.repairId,
  )
  const latestReady = query.data?.find(
    (row) => row.kind === 'invoice_ready' && !row.repairId,
  )
  const latestCollected = query.data?.find(
    (row) => row.kind === 'invoice_collected' && !row.repairId,
  )
  const latestRepairs =
    query.data?.filter(
      (row, index, rows) =>
        row.repairId &&
        rows.findIndex((item) => item.repairId === row.repairId) === index,
    ) ?? []
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">WhatsApp notifications</h2>
      {query.isLoading && (
        <p className="text-sm text-muted-foreground">
          Loading notification history…
        </p>
      )}
      {query.isError && (
        <p className="text-sm text-muted-foreground">
          Notification history could not be loaded.
        </p>
      )}
      {query.data && (
        <>
          <div className="divide-y rounded-lg border px-3">
            {[
              { label: 'Invoice', row: latestInvoice },
              { label: 'Ready for pickup', row: latestReady },
              { label: 'Thank you for collecting', row: latestCollected },
              ...latestRepairs.map((row) => ({ label: 'Repair ready', row })),
            ].map(({ label, row }) => (
              <div
                key={row?.id ?? label}
                className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
              >
                <div>
                  <p className="font-medium">{label}</p>
                  <p className="text-muted-foreground">
                    {row ? deliverySummary(row) : 'Not sent'}
                  </p>
                  {row && (
                    <p className="text-xs text-muted-foreground">
                      {new Date(row.createdAt).toLocaleString()}
                    </p>
                  )}
                </div>
                {row && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setResend(row)}
                  >
                    Preview resend
                  </Button>
                )}
              </div>
            ))}
          </div>
          {query.data.length > 0 && (
            <details
              onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
            >
              <summary className="cursor-pointer text-sm text-muted-foreground">
                View history ({query.data.length})
              </summary>
              {historyOpen && (
                <div className="mt-3 space-y-2">
                  {query.data.map((row) => (
                    <div key={row.id} className="rounded-lg border p-3 text-sm">
                      <p className="font-medium">
                        {row.repairId ? 'Repair ready' : kindLabels[row.kind]}
                      </p>
                      {row.sendCount > 1 && (
                        <p className="text-muted-foreground">
                          {row.sendCount} sends
                        </p>
                      )}
                      <p className="text-muted-foreground">
                        {new Date(row.createdAt).toLocaleString()} ·{' '}
                        {deliverySummary(row)}
                      </p>
                      {row.state === 'stale' && (
                        <p className="text-muted-foreground">
                          Remaining deliveries cancelled after the invoice
                          changed.
                        </p>
                      )}
                      <VersionDeliveryDetails id={row.id} />
                    </div>
                  ))}
                </div>
              )}
            </details>
          )}
        </>
      )}
      <NotificationDialog
        invoiceId={resend ? invoiceId : null}
        kind={
          resend?.kind === 'invoice_ready' ||
          resend?.kind === 'invoice_collected'
            ? resend.kind
            : 'manual_resend'
        }
        resendOf={resend?.id}
        repairId={resend?.repairId ?? undefined}
        onClose={() => setResend(null)}
      />
    </section>
  )
}

function VersionDeliveryDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const query = useNotificationSends(id, open)
  const sends = query.data ?? []
  return (
    <details
      className="mt-2"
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
              {recipient.customers.map((customer) => customer.name).join(', ')}{' '}
              · <span dir="ltr">{recipient.normalizedMobile}</span> ·{' '}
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
