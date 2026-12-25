import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  Banknote,
  FilePlus,
  HandCoins,
  MessageCircle,
  PackageCheck,
  PackageX,
  Pencil,
  ShieldCheck,
  Undo2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CURRENCY } from '@/lib/currency'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import {
  NotificationEntry,
  hasDeliveryProblem,
  latestNotifications,
} from '@/features/notifications/notification-entry'
import { useNotificationHistory } from '@/features/notifications/hooks/use-notification-history'
import type { NotificationHistoryRow } from '@/features/notifications/types'
import { StaffName } from '@/features/users/components/staff-name'
import { useInvoiceHistory } from '../hooks/use-invoice-history'
import type { FieldChange, InvoiceHistoryEntry } from '../types/invoice-history'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

function formatAmount(value: number) {
  return currencyFormatter.format(value)
}

function entryKey(entry: InvoiceHistoryEntry) {
  switch (entry.kind) {
    case 'created':
      return `created-${entry.at}`
    case 'collection':
      // An order can be collected again after an undo.
      return `collection-${entry.orderId}-${entry.at}`
    default:
      return `${entry.kind}-${entry.id}`
  }
}

function EditDetails({ changes }: { changes: FieldChange[] }) {
  if (changes.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No field changes recorded.
      </p>
    )
  }
  return (
    <ul className="mt-2 space-y-1">
      {changes.map((change) => (
        <li
          key={change.path}
          className="flex flex-wrap items-baseline gap-x-2 text-xs"
        >
          <span className="font-medium">{change.label}</span>
          <span className="text-muted-foreground line-through">
            {change.before ?? '—'}
          </span>
          <span aria-hidden="true">→</span>
          <span>{change.after ?? '—'}</span>
        </li>
      ))}
    </ul>
  )
}

function EditedEntry({
  entry,
}: {
  entry: Extract<InvoiceHistoryEntry, { kind: 'edited' }>
}) {
  const [open, setOpen] = useState(false)
  const totalChanged =
    entry.totalBefore !== null &&
    entry.totalAfter !== null &&
    entry.totalBefore !== entry.totalAfter
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 text-start text-sm hover:underline"
        aria-expanded={open}
      >
        <span className="font-medium">
          Edited {entry.changes.length}{' '}
          {entry.changes.length === 1 ? 'field' : 'fields'}
        </span>
        {totalChanged && (
          <span className="text-xs text-muted-foreground">
            {formatAmount(entry.totalBefore as number)} →{' '}
            {formatAmount(entry.totalAfter as number)}
          </span>
        )}
      </button>
      {open && <EditDetails changes={entry.changes} />}
    </div>
  )
}

function paymentLabel(amount: number, paymentType: string | null) {
  return paymentType
    ? `${formatAmount(amount)} ${paymentType}`
    : formatAmount(amount)
}

function CorrectionEntry({
  entry,
}: {
  entry: Extract<InvoiceHistoryEntry, { kind: 'correction' }>
}) {
  return (
    <div className="text-sm">
      {entry.action === 'removed' ? (
        <>
          <span className="font-medium">Payment removed</span>{' '}
          <span className="tabular-nums text-muted-foreground line-through">
            {paymentLabel(entry.amountBefore, entry.paymentTypeBefore)}
          </span>
        </>
      ) : (
        <>
          <span className="font-medium">Payment corrected</span>{' '}
          <span className="tabular-nums text-muted-foreground line-through">
            {paymentLabel(entry.amountBefore, entry.paymentTypeBefore)}
          </span>{' '}
          <span aria-hidden="true">→</span>{' '}
          <span className="tabular-nums">
            {paymentLabel(
              entry.amountAfter ?? entry.amountBefore,
              entry.paymentTypeAfter,
            )}
          </span>
        </>
      )}
      <p className="text-xs text-muted-foreground">Reason: {entry.reason}</p>
    </div>
  )
}

function EntryBody({
  entry,
  issuedAt,
}: {
  entry: InvoiceHistoryEntry
  issuedAt?: string | null
}) {
  switch (entry.kind) {
    case 'created':
      return (
        <span className="text-sm">
          <span className="font-medium">Invoice created</span>
          {issuedAt && (
            <span className="text-muted-foreground"> at {issuedAt}</span>
          )}
        </span>
      )
    case 'edited':
      return <EditedEntry entry={entry} />
    case 'payment':
      return (
        <span className="text-sm">
          <span className="font-medium">Payment</span>{' '}
          <span className="tabular-nums">{formatAmount(entry.amount)}</span>
          {entry.paymentType && (
            <span className="text-muted-foreground capitalize">
              {' '}
              · {entry.paymentType}
            </span>
          )}
        </span>
      )
    case 'collection':
      return (
        <span className="text-sm">
          <span className="font-medium">Collected</span>{' '}
          <span className="text-muted-foreground">
            garment #{entry.orderNumber}
          </span>
        </span>
      )
    case 'uncollection':
      return (
        <div className="text-sm">
          <span className="font-medium">Collection undone</span>{' '}
          <span className="text-muted-foreground">
            garment #{entry.orderNumber}
          </span>
          <p className="text-xs text-muted-foreground">
            Reason: {entry.reason}
          </p>
        </div>
      )
    case 'return':
      return (
        <span className="text-sm">
          <span className="font-medium capitalize">{entry.returnKind}</span>{' '}
          <span className="tabular-nums">{formatAmount(entry.amount)}</span>
          <span className="text-muted-foreground"> · {entry.reason}</span>
        </span>
      )
    case 'correction':
      return <CorrectionEntry entry={entry} />
    case 'refund':
      return (
        <span className="text-sm">
          <span className="font-medium">Refund</span>{' '}
          <span className="tabular-nums">{formatAmount(entry.amount)}</span>
          <span className="text-muted-foreground">
            {' '}
            ·{' '}
            {entry.giftCardCode
              ? `gift card ${entry.giftCardCode}`
              : entry.paymentType}
          </span>
        </span>
      )
  }
}

function entryIcon(entry: InvoiceHistoryEntry) {
  switch (entry.kind) {
    case 'created':
      return <FilePlus className="h-3.5 w-3.5" />
    case 'edited':
      return <Pencil className="h-3.5 w-3.5" />
    case 'payment':
      return <Banknote className="h-3.5 w-3.5" />
    case 'collection':
      return <PackageCheck className="h-3.5 w-3.5" />
    case 'uncollection':
      return <PackageX className="h-3.5 w-3.5" />
    case 'return':
      return <Undo2 className="h-3.5 w-3.5" />
    case 'refund':
      return <HandCoins className="h-3.5 w-3.5" />
    case 'correction':
      return <ShieldCheck className="h-3.5 w-3.5" />
  }
}

/** Null hides the name; a collection has never recorded who did it. */
function entryActor(entry: InvoiceHistoryEntry): ReactNode {
  return entry.kind === 'collection' ? null : <StaffName userId={entry.actor} />
}

/** How many entries show before "Show all". */
const COLLAPSED_COUNT = 3

/**
 * Everything that has happened to an invoice, newest first: edits, money,
 * collections, returns and WhatsApp messages in one list.
 */
export function InvoiceActivity({
  invoiceId,
  issuedAt,
}: {
  invoiceId: string
  /** The branch that issued the invoice. */
  issuedAt?: string | null
}) {
  const [showAll, setShowAll] = useState(false)
  const [resend, setResend] = useState<NotificationHistoryRow | null>(null)
  const history = useInvoiceHistory(invoiceId)
  const notifications = useNotificationHistory(invoiceId)
  const latest = new Set(latestNotifications(notifications.data ?? []).values())

  const entries = [
    // Reversed first, so events stamped together keep newest-first order.
    ...[...(history.data ?? [])].reverse().map((entry) => ({
      key: entryKey(entry),
      at: entry.at,
      icon: entryIcon(entry),
      body: <EntryBody entry={entry} issuedAt={issuedAt} />,
      actor: entryActor(entry),
      needsAttention: false,
    })),
    ...(notifications.data ?? []).map((row) => ({
      key: `notification-${row.id}`,
      at: row.createdAt,
      icon: <MessageCircle className="h-3.5 w-3.5" />,
      body: (
        <NotificationEntry
          row={row}
          onResend={latest.has(row) ? () => setResend(row) : undefined}
        />
      ),
      actor: null,
      needsAttention: latest.has(row) && hasDeliveryProblem(row),
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  // A message that didn't get through is never folded away.
  const visible = showAll
    ? entries
    : entries.filter(
        (entry, index) => index < COLLAPSED_COUNT || entry.needsAttention,
      )
  const isLoading = history.isLoading || notifications.isLoading

  return (
    <section
      aria-labelledby="invoice-activity-heading"
      className="rounded-xl border bg-card px-5 pt-4 pb-3 shadow-sm"
    >
      <h2 id="invoice-activity-heading" className="text-base font-semibold">
        Activity
      </h2>
      {isLoading && (
        <p className="py-2 text-sm text-muted-foreground">Loading activity…</p>
      )}
      {history.isError && (
        <p className="py-2 text-sm text-muted-foreground">
          History could not be loaded.
        </p>
      )}
      {notifications.isError && (
        <p className="py-2 text-sm text-muted-foreground">
          WhatsApp messages could not be loaded.
        </p>
      )}
      {!isLoading &&
        !history.isError &&
        !notifications.isError &&
        entries.length === 0 && (
          <p className="py-2 text-sm text-muted-foreground">
            No activity recorded.
          </p>
        )}
      <ol className="mt-1">
        {visible.map((entry) => (
          <li key={entry.key} className="flex items-start gap-3 py-2">
            <span aria-hidden="true" className="mt-1 text-muted-foreground">
              {entry.icon}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4">
              <div className="min-w-0">{entry.body}</div>
              <div className="text-xs text-muted-foreground">
                {entry.actor && <>{entry.actor} · </>}
                <time dateTime={entry.at}>
                  {new Date(entry.at).toLocaleString('en-US', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </time>
              </div>
            </div>
          </li>
        ))}
      </ol>
      {(showAll || visible.length < entries.length) && (
        <Button
          type="button"
          variant="link"
          className="px-0 text-info"
          aria-expanded={showAll}
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll ? 'Show less' : `Show all ${entries.length}`}
        </Button>
      )}
      <NotificationDialog
        invoiceId={resend ? invoiceId : null}
        kind={
          resend?.kind === 'invoice_ready' ? 'invoice_ready' : 'manual_resend'
        }
        resendOf={resend?.id}
        repairId={resend?.repairId ?? undefined}
        onClose={() => setResend(null)}
      />
    </section>
  )
}
