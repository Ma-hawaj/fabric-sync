import { Fragment, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  CheckIcon,
  FileDownIcon,
  MessageCircleIcon,
  PackageCheckIcon,
  PencilIcon,
  Undo2Icon,
} from 'lucide-react'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { RowActions } from '@/components/data-table/row-actions'
import { StatusBadge } from '@/components/status-badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { CustomerLink } from '@/features/customers/components/customer-link'
import { invoiceReference } from '@/features/invoices/lib/invoice-reference'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { latestNotifications } from '@/features/notifications/notification-entry'
import { MarkReadyDialog } from '@/features/notifications/readiness-controls'
import { useNotificationHistory } from '@/features/notifications/hooks/use-notification-history'
import type { NotificationKind } from '@/features/notifications/types'
import { ReturnsPanel } from '@/features/returns/components/returns-panel'
import { useReturns } from '@/features/returns/hooks/use-returns'
import { eligibleLines } from '@/features/returns/lib/return-schema'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { cn } from '@/lib/utils'
import { CollectInvoiceDialog } from './components/collect-invoice-dialog'
import { InvoiceActivity } from './components/invoice-activity'
import { InvoiceBalanceCard } from './components/invoice-balance-card'
import { InvoiceItemsCard } from './components/invoice-items-card'
import { RecordPaymentDialog } from './components/record-payment-dialog'
import { useInvoice } from './hooks/use-invoice'
import {
  customerKey,
  formatDay,
  invoiceHeadline,
  nextStep,
} from './lib/invoice-overview'
import { downloadInvoicePdf } from './lib/print-invoice'
import type { Invoice, InvoiceCustomer } from './types/invoices'
import type { InvoiceDetail } from './types/invoice-detail'

type OpenDialog = 'ready' | 'collect' | 'payment' | 'return' | null

/**
 * One invoice, led by what staff need at the counter: what is owed, how far
 * along the garments are, and the single next step. Every other action is in
 * the "More actions" menu or beside the thing it acts on.
 */
export function InvoiceDetailPage({ invoiceId }: { invoiceId: string }) {
  const { data: detail, isLoading, isError } = useInvoice(invoiceId)
  const { data: adjustments } = useReturns(invoiceId)
  const { data: notifications } = useNotificationHistory(invoiceId)
  const navigate = useNavigate()
  const { user } = useAuth()
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const [preview, setPreview] = useState<NotificationKind | null>(null)

  if (isLoading) {
    return (
      <div className="text-center text-sm text-muted-foreground">
        Loading invoice details...
      </div>
    )
  }

  if (isError || !detail) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive">
        Could not load this invoice.
      </div>
    )
  }

  // The collect and payment dialogs were built around the list row's
  // `Invoice`, so the detail is narrowed into that shape for them.
  const invoice = toInvoice(detail)
  const status = invoiceHeadline(detail)
  const step = nextStep(detail)
  const pending = detail.pendingOrderCount ?? 0
  const sent = latestNotifications(notifications ?? [])
  const canNotifyReady =
    detail.collectionMethod === 'pickup' &&
    (detail.readinessStatus === 'ready' ||
      detail.readinessStatus === 'partially_ready')
  // Managers correct payments; the backend refuses once returns or refunds
  // have been settled against them, so the actions hide then too.
  const canCorrectPayments =
    canAccess(user, 'PATCH', '/invoices/:id/payments/:paymentId') &&
    adjustments !== undefined &&
    adjustments.returns.length === 0 &&
    adjustments.refunds.length === 0

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight">
              Invoice {invoiceReference(detail.kind, detail.invoiceNumber)}
            </h1>
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {invoice.customers.length === 0
              ? 'Walk-in customer'
              : invoice.customers.map((customer, index) => (
                  <Fragment key={customerKey(customer)}>
                    {index > 0 && ', '}
                    <CustomerLink customerId={customer.customerId}>
                      {customer.name}
                    </CustomerLink>
                  </Fragment>
                ))}
            {` · ${formatDay(detail.date)}`}
            {detail.documentKind === 'redemption_receipt' &&
              ' · Gift card redemption receipt'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ExportPdfButton invoiceId={detail.id} />
          <RowActions
            label="More actions"
            className={cn(
              buttonVariants({ variant: 'outline', size: 'icon-lg' }),
              'text-foreground',
            )}
            items={[
              {
                permission: { method: 'PUT', path: '/invoices/:id' },
                // The reason sits in the label: a disabled item can't show
                // a tooltip.
                label:
                  detail.kind === 'repair'
                    ? 'Edit from its repair'
                    : detail.hasAdjustments
                      ? 'Edit (has returns)'
                      : 'Edit invoice',
                icon: PencilIcon,
                disabled: detail.kind === 'repair' || detail.hasAdjustments,
                onClick: () =>
                  void navigate({
                    to: '/invoices/$invoiceId/edit',
                    params: { invoiceId: detail.id },
                  }),
              },
              {
                permission: {
                  method: 'POST',
                  path: '/invoices/:id/notifications',
                },
                label: sent.has('invoice')
                  ? 'Resend on WhatsApp'
                  : 'Send on WhatsApp',
                icon: MessageCircleIcon,
                onClick: () => setPreview('manual_resend'),
              },
              ...(step === 'ready'
                ? [
                    {
                      permission: {
                        method: 'POST',
                        path: '/invoices/:id/collect',
                      },
                      label: 'Mark collected',
                      icon: CheckIcon,
                      onClick: () => setDialog('collect'),
                    },
                  ]
                : []),
              {
                permission: { method: 'POST', path: '/invoices/:id/returns' },
                label: 'Return or refund',
                icon: Undo2Icon,
                disabled:
                  !adjustments || eligibleLines(adjustments.lines).length === 0,
                onClick: () => setDialog('return'),
                separatorBefore: true,
              },
            ]}
          />
          {step === 'ready' && (
            <PermissionGuard method="POST" path="/invoices/:id/ready">
              <Button size="lg" onClick={() => setDialog('ready')}>
                <PackageCheckIcon />
                {pending < detail.orderCount && pending > 0
                  ? `Mark ${pending} remaining ready`
                  : 'Mark ready'}
              </Button>
            </PermissionGuard>
          )}
          {step === 'collect' && (
            <PermissionGuard method="POST" path="/invoices/:id/collect">
              <Button size="lg" onClick={() => setDialog('collect')}>
                <CheckIcon />
                Mark collected
              </Button>
            </PermissionGuard>
          )}
        </div>
      </header>

      {/* The balance comes first when stacked, so a phone opens on it. */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="lg:col-start-2 lg:row-start-1">
          <InvoiceBalanceCard
            detail={detail}
            adjustments={adjustments}
            canCorrect={canCorrectPayments}
            paymentIsNext={step === null}
            onRecordPayment={() => setDialog('payment')}
          />
        </div>
        <div className="min-w-0 space-y-5 lg:col-start-1 lg:row-start-1">
          <InvoiceItemsCard
            detail={detail}
            returns={adjustments?.returns ?? []}
            action={
              canNotifyReady && (
                <PermissionGuard
                  method="POST"
                  path="/invoices/:id/notifications"
                >
                  <Button
                    size="lg"
                    variant="outline"
                    onClick={() => setPreview('invoice_ready')}
                  >
                    <MessageCircleIcon />
                    {sent.has('ready') ? 'Notify again' : 'Notify customer'}
                  </Button>
                </PermissionGuard>
              )
            }
          />
          <ReturnsPanel
            invoiceId={detail.id}
            dialogOpen={dialog === 'return'}
            onDialogClose={() => setDialog(null)}
          />
          <InvoiceActivity
            invoiceId={detail.id}
            issuedAt={detail.issuingBranchName}
          />
        </div>
      </div>

      <NotificationDialog
        invoiceId={preview ? invoiceId : null}
        kind={preview ?? 'manual_resend'}
        onClose={() => setPreview(null)}
      />
      {/* Stays mounted: it follows up with the pickup notice preview. */}
      <MarkReadyDialog
        target={
          dialog === 'ready'
            ? {
                id: detail.id,
                invoiceId: detail.id,
                scope: 'invoices',
                collectionMethod: detail.collectionMethod,
              }
            : null
        }
        onClose={() => setDialog(null)}
      />
      <CollectInvoiceDialog
        invoice={dialog === 'collect' ? invoice : null}
        onOpenChange={(open) => !open && setDialog(null)}
      />
      <RecordPaymentDialog
        invoice={dialog === 'payment' ? invoice : null}
        onOpenChange={(open) => !open && setDialog(null)}
      />
    </div>
  )
}

function ExportPdfButton({ invoiceId }: { invoiceId: string }) {
  const [isPrinting, setIsPrinting] = useState(false)

  return (
    <Button
      size="lg"
      variant="outline"
      disabled={isPrinting}
      onClick={() => {
        setIsPrinting(true)
        const pending = downloadInvoicePdf(invoiceId).finally(() =>
          setIsPrinting(false),
        )
        toast.promise(pending, {
          loading: 'Preparing the invoice...',
          success: 'Invoice PDF downloaded.',
          error: 'Could not prepare this invoice. Please try again.',
        })
      }}
    >
      <FileDownIcon />
      Export PDF
    </Button>
  )
}

function toInvoice(detail: InvoiceDetail): Invoice {
  const customers = detail.buyer
    ? [detail.buyer]
    : deduplicateCustomers(
        detail.lines
          .map((line) => line.customer)
          .filter((customer): customer is InvoiceCustomer => customer !== null),
      )

  return {
    id: detail.id,
    createdBy: detail.createdBy,
    invoiceNumber: detail.invoiceNumber,
    date: detail.date,
    targetDate: detail.targetDate,
    customers,
    itemCount: detail.lines.length,
    materials: [
      ...new Set(
        detail.lines
          .filter((line) => line.kind !== 'gift_card')
          .map((line) => line.description),
      ),
    ],
    totalPrice: detail.totals.total,
    netTotal: detail.totals.netTotal,
    amountCredited: detail.totals.amountCredited,
    amountRefunded: detail.totals.cashRefunded + detail.totals.giftCardRefunded,
    refundDue: detail.totals.refundDue,
    urgentCharge: detail.totals.urgentCharge,
    collectionMethod: detail.collectionMethod,
    paymentStatus: detail.paymentStatus,
    amountPaid: detail.totals.netAmountPaid,
    balanceDue: detail.totals.balanceDue,
    paymentMethod: detail.paymentMethod,
    giftCardRedeemed: detail.totals.netGiftCardRedeemed,
    collected: detail.collected,
    orderCount: detail.orderCount,
    collectedOrderCount: detail.collectedOrderCount,
    lastCollectedAt: detail.lastCollectedAt,
    receivingLocation: detail.branchName,
    // The detail endpoint carries no production locations (lines carry no
    // location), so the list's production filter has nothing to reuse here —
    // the dialog only needs the money and collection state.
    productionLocations: [],
  }
}

function deduplicateCustomers(customers: InvoiceCustomer[]): InvoiceCustomer[] {
  return [
    ...new Map(
      customers.map((customer) => [customerKey(customer), customer]),
    ).values(),
  ]
}
