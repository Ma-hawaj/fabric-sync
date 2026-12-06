import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { RepairsPage } from './repairs'
import { printInvoiceDocument } from '@/features/invoices/lib/print-invoice'
import { printRepairDocument } from './lib/print-repair'
import { useAuth } from '@/lib/auth'
import type { RepairListItem } from './types/orders'

const callbacks = vi.hoisted(() => ({
  printInvoice: (_repair: RepairListItem) => {},
  printSlip: (_repair: RepairListItem) => {},
}))
vi.mock('./hooks/use-update-repair', () => ({
  useUpdateRepair: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('@/features/notifications/notification-dialog', () => ({
  NotificationDialog: () => null,
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))
vi.mock('@/features/invoices/lib/print-invoice', () => ({
  printInvoiceDocument: vi.fn(),
}))
vi.mock('./lib/print-repair', () => ({ printRepairDocument: vi.fn() }))
vi.mock('@/hooks/use-list-params', () => ({
  useListParams: () => ({ searchParams: new URLSearchParams() }),
}))
vi.mock('@/hooks/use-data-table', () => ({
  useDataTable: () => ({ table: {} }),
}))
vi.mock('./hooks/use-repairs', () => ({
  useRepairs: () => ({ data: [], pageCount: 0, total: 0, isLoading: false }),
}))
vi.mock('./components/repair-columns', () => ({
  getRepairColumns: (handlers: {
    onPrintInvoice: typeof callbacks.printInvoice
    onPrintSlip: typeof callbacks.printSlip
  }) => {
    callbacks.printInvoice = handlers.onPrintInvoice
    callbacks.printSlip = handlers.onPrintSlip
    return []
  },
}))
vi.mock('@/components/data-table/data-table', () => ({ DataTable: () => null }))
vi.mock('@/components/data-table/data-table-toolbar', () => ({
  DataTableToolbar: () => null,
}))
vi.mock('./components/receive-repair-dialog', () => ({
  ReceiveRepairDialog: () => null,
}))
vi.mock('./components/create-repair-dialog', () => ({
  CreateRepairDialog: ({
    onOpenChange,
  }: {
    onOpenChange: (open: boolean) => void
  }) => (
    <div role="dialog">
      <button onClick={() => onOpenChange(false)}>Cancel</button>
    </div>
  ),
}))
afterEach(cleanup)

describe('repair print errors', () => {
  it('passes the rejected invoice print promise to the error toast', async () => {
    vi.mocked(printInvoiceDocument).mockRejectedValueOnce(
      new Error('Printing failed'),
    )
    render(<RepairsPage />)
    callbacks.printInvoice({
      orderId: 'order-1',
      id: 'repair-1',
      repairInvoiceId: 'inv-1',
    } as RepairListItem)
    const [pending, messages] = vi.mocked(toast.promise).mock.calls[0]
    await expect(pending).rejects.toThrow('Printing failed')
    expect(messages?.error).toBe(
      'Could not prepare this invoice. Please try again.',
    )
    expect(printInvoiceDocument).toHaveBeenCalledWith('inv-1')
  })

  it('prints the workshop slip for the order and repair', async () => {
    vi.mocked(toast.promise).mockClear()
    vi.mocked(printRepairDocument).mockResolvedValueOnce(undefined)
    render(<RepairsPage />)
    callbacks.printSlip({
      orderId: 'order-1',
      id: 'repair-1',
    } as RepairListItem)
    expect(printRepairDocument).toHaveBeenCalledWith('order-1', 'repair-1')
    const [pending] = vi.mocked(toast.promise).mock.calls[0]
    await expect(pending).resolves.toBeUndefined()
  })
})
