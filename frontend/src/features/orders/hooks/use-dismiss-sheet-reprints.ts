import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, apiClient } from '@/lib/api'
import type { Order } from '../types/orders'

export type DismissableOrder = Pick<Order, 'orderNumber' | 'sheetVersion'>

/**
 * Records that these orders, changed after they were printed, need no new
 * sheet. They come back if they change again.
 */
export function useDismissSheetReprints() {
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
    const pending = mutation.mutateAsync(orders)
    toast.promise(pending, {
      loading: 'Saving...',
      success:
        orders.length === 1
          ? 'Marked as needing no reprint.'
          : `${orders.length} orders marked as needing no reprint.`,
      error: (error) =>
        error instanceof ApiError && error.status === 409
          ? 'The order changed again. Check it before dismissing the reprint.'
          : 'Could not dismiss the reprint. Please try again.',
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
