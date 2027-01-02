import { PrinterCheckIcon, PrinterIcon } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { usePresetCounts } from '@/hooks/use-preset-counts'
import { cn } from '@/lib/utils'
import { StaffName } from '@/features/users/components/staff-name'
import { useDismissSheets } from '../hooks/use-dismiss-sheets'
import {
  MAX_SHEET_ORDERS,
  NothingToPrintError,
  PRINT_TOAST,
  needsSheet,
  nextToPrint,
  noSheetLabel,
  printOrderSheets,
  sheetStatusLabel,
} from '../lib/order-sheets'
import { TO_PRINT_PRESET } from '../lib/order-presets'
import type { Order } from '../types/orders'

/**
 * Whether the workshop has the order's current sheet. Loud only while it
 * matters: a finished or closed order that never had one shows a dash.
 */
export function SheetStatusBadge({ order }: { order: Order }) {
  const label = sheetStatusLabel(order)
  if (!label) return <span className="text-muted-foreground">—</span>
  if (!needsSheet(order)) {
    return (
      <StatusBadge>
        <PrinterCheckIcon aria-hidden="true" />
        {label}
      </StatusBadge>
    )
  }
  const changed = order.sheetStatus === 'changed'
  return (
    <StatusBadge
      tone={changed ? 'warning' : 'danger'}
      className={
        changed
          ? 'border-warning/50 bg-warning/10 font-semibold dark:bg-warning/10'
          : 'border-destructive/50 bg-destructive/10 font-semibold dark:bg-destructive/10'
      }
    >
      <PrinterIcon aria-hidden="true" />
      {label}
    </StatusBadge>
  )
}

/** The Orders table's cell: the status, with a print button while one is due. */
export function SheetStatusCell({ order }: { order: Order }) {
  return (
    <div className="flex items-center gap-1">
      <SheetStatusBadge order={order} />
      {needsSheet(order) && (
        <PermissionGuard method="POST" path="/orders/sheets">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Print ORD-${order.orderNumber}'s sheet`}
            title="Print the sheet"
            onClick={() =>
              toast.promise(printOrderSheets([order]), PRINT_TOAST)
            }
          >
            <PrinterIcon />
          </Button>
        </PermissionGuard>
      )}
    </div>
  )
}

/** The line above an order's production checklist. */
export function OrderSheetRow({ order }: { order: Order }) {
  const due = needsSheet(order)
  const neverPrinted =
    order.sheetStatus === 'not_printed' || order.sheetStatus === 'not_needed'
  const waived =
    order.sheetStatus === 'dismissed' || order.sheetStatus === 'not_needed'
  const { dismiss, isPending } = useDismissSheets()
  return (
    <div
      className={
        due
          ? 'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3'
          : 'flex items-center justify-between gap-2 rounded-lg border border-border/60 p-3'
      }
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium">Order sheet</span>
          <SheetStatusBadge order={order} />
        </div>
        {!neverPrinted && order.sheetPrintedAt && (
          <p className="mt-1 text-xs text-muted-foreground">
            Last printed {new Date(order.sheetPrintedAt).toLocaleString()}
            {order.sheetPrintedBy && (
              <>
                {' by '}
                <StaffName userId={order.sheetPrintedBy} />
              </>
            )}
          </p>
        )}
        {waived && order.sheetDismissedAt && (
          <p className="mt-1 text-xs text-muted-foreground">
            {order.sheetStatus === 'dismissed'
              ? 'Changed since, reprint dismissed'
              : 'Marked as not needed'}{' '}
            {new Date(order.sheetDismissedAt).toLocaleString()}
            {order.sheetDismissedBy && (
              <>
                {' by '}
                <StaffName userId={order.sheetDismissedBy} />
              </>
            )}
          </p>
        )}
      </div>
      <div className="ms-auto flex flex-wrap justify-end gap-2">
        {due && (
          <PermissionGuard method="POST" path="/orders/sheet-dismissals">
            <Button
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={() => void dismiss([order])}
            >
              {noSheetLabel(order)}
            </Button>
          </PermissionGuard>
        )}
        <PermissionGuard method="POST" path="/orders/sheets">
          <Button
            size="sm"
            variant={due ? 'default' : 'ghost'}
            onClick={() =>
              toast.promise(printOrderSheets([order]), PRINT_TOAST)
            }
          >
            <PrinterIcon />
            {neverPrinted ? 'Print' : 'Print Again'}
          </Button>
        </PermissionGuard>
      </div>
    </div>
  )
}

interface PrintQueueButtonProps {
  today: Date
  /** In a table toolbar: only the icon and the count on a phone. */
  compact?: boolean
}

/** Prints everything waiting for a sheet; nothing to show when nothing is. */
export function PrintQueueButton(props: PrintQueueButtonProps) {
  return (
    <PermissionGuard method="POST" path="/orders/sheets">
      <PrintQueue {...props} />
    </PermissionGuard>
  )
}

function PrintQueue({ today, compact = false }: PrintQueueButtonProps) {
  const queryClient = useQueryClient()
  const count = usePresetCounts({
    queryName: 'orders',
    endpoint: '/orders',
    presets: [TO_PRINT_PRESET],
    today,
  })[TO_PRINT_PRESET.id]
  if (!count) return null

  const print = async () => {
    const pending = printOrderSheets(nextToPrint)
    const id = toast.loading(PRINT_TOAST.loading)
    try {
      await pending
      toast.success(PRINT_TOAST.success, { id })
    } catch (error) {
      if (error instanceof NothingToPrintError) {
        toast.info(error.message, { id })
        void queryClient.invalidateQueries({ queryKey: ['orders'] })
      } else {
        toast.error(PRINT_TOAST.error(error), { id })
      }
    }
  }

  return (
    <Button
      className={cn('h-8', compact && 'max-sm:px-2')}
      title="Prints every order waiting for a sheet, whatever the table shows"
      onClick={() => void print()}
    >
      <PrinterIcon />
      <span className={cn(compact && 'max-sm:sr-only')}>
        {count > MAX_SHEET_ORDERS
          ? `Print Next ${MAX_SHEET_ORDERS} of ${count} Waiting`
          : `Print ${count} Waiting`}
      </span>
      {compact && (
        <span aria-hidden="true" className="sm:hidden">
          {count}
        </span>
      )}
    </Button>
  )
}
