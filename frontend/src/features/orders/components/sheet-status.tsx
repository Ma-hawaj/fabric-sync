import { PrinterCheckIcon, PrinterIcon } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/permission-guard'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { usePresetCounts } from '@/hooks/use-preset-counts'
import { StaffName } from '@/features/users/components/staff-name'
import {
  MAX_SHEET_ORDERS,
  NothingToPrintError,
  PRINT_TOAST,
  needsSheet,
  nextToPrint,
  printOrderSheets,
} from '../lib/order-sheets'
import { TO_PRINT_PRESET } from '../lib/order-presets'
import type { Order } from '../types/orders'

/**
 * Whether the workshop has the order's current sheet. Loud only while it
 * matters: a finished or closed order that never had one shows a dash.
 */
export function SheetStatusBadge({ order }: { order: Order }) {
  if (needsSheet(order)) {
    return order.sheetStatus === 'changed' ? (
      <StatusBadge
        tone="warning"
        className="border-warning/50 bg-warning/10 font-semibold dark:bg-warning/10"
      >
        <PrinterIcon aria-hidden="true" />
        Changed since print
      </StatusBadge>
    ) : (
      <StatusBadge
        tone="danger"
        className="border-destructive/50 bg-destructive/10 font-semibold dark:bg-destructive/10"
      >
        <PrinterIcon aria-hidden="true" />
        Not printed
      </StatusBadge>
    )
  }
  if (order.sheetStatus !== 'printed') {
    return <span className="text-muted-foreground">—</span>
  }
  return (
    <StatusBadge>
      <PrinterCheckIcon aria-hidden="true" />
      Printed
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
              toast.promise(printOrderSheets([order.id]), PRINT_TOAST)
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
  return (
    <div
      className={
        due
          ? 'flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3'
          : 'flex items-center justify-between gap-2 rounded-lg border border-border/60 p-3'
      }
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium">Order sheet</span>
          <SheetStatusBadge order={order} />
        </div>
        {order.sheetStatus !== 'not_printed' && order.sheetPrintedAt && (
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
      </div>
      <PermissionGuard method="POST" path="/orders/sheets">
        <Button
          size="sm"
          variant={due ? 'default' : 'ghost'}
          onClick={() =>
            toast.promise(printOrderSheets([order.id]), PRINT_TOAST)
          }
        >
          <PrinterIcon />
          {order.sheetStatus === 'not_printed' ? 'Print' : 'Print Again'}
        </Button>
      </PermissionGuard>
    </div>
  )
}

/** Prints everything waiting for a sheet; nothing to show when nothing is. */
export function PrintQueueButton({ today }: { today: Date }) {
  return (
    <PermissionGuard method="POST" path="/orders/sheets">
      <PrintQueue today={today} />
    </PermissionGuard>
  )
}

function PrintQueue({ today }: { today: Date }) {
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
    <Button className="self-end xl:self-auto" onClick={() => void print()}>
      <PrinterIcon />
      {count > MAX_SHEET_ORDERS
        ? `Print Next ${MAX_SHEET_ORDERS} of ${count} Orders`
        : count === 1
          ? 'Print 1 Order'
          : `Print All ${count} Orders`}
    </Button>
  )
}
