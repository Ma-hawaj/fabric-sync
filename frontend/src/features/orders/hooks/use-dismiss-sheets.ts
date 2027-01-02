import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, apiClient } from '@/lib/api'
import type { Order } from '../types/orders'

export type DismissableOrder = Pick<
  Order,
  'orderNumber' | 'sheetStatus' | 'sheetVersion'
>

/**
 * Records that these orders, never printed or changed since, need no sheet.
 * They come back if they change again.
 */
export function useDismissSheets() {
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: async (orders: DismissableOrder[]) => {
      await apiClient.post('/orders/sheet-dismissals', {
        orders: orders.map(({ orderNumber, sheetVersion = '' }) => ({
          orderNumber,
          version: sheetVersion,
        })),
      })
    },
    // A refusal means the orders moved on since they were loaded.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['orders'] }),
  })

  /** Resolves false, having said why, when it could not be recorded. */
  const dismiss = async (orders: DismissableOrder[]): Promise<boolean> => {
    const needed = orders.some((order) => order.sheetStatus === 'changed')
      ? 'reprint'
      : 'sheet'
    const pending = mutation.mutateAsync(orders)
    toast.promise(pending, {
      loading: 'Saving...',
      success:
        orders.length === 1
          ? `Marked as needing no ${needed}.`
          : `${orders.length} orders marked as needing no ${needed}.`,
      error: (error) =>
        error instanceof ApiError && error.status === 409
          ? 'The order changed since you opened it. Check it and try again.'
          : 'Could not save that. Please try again.',
    })
    try {
      await pending
      return true
    } catch {
      return false
    }
  }

  return { dismiss, isPending: mutation.isPending }
}
