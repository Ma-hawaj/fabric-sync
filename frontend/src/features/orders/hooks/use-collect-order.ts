import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { CollectionPayment } from '@/features/invoices/lib/split-payments'
import type { Order } from '../types/orders'

interface CollectOrderInput {
  orderId: string
  /** Taken at this pickup, one per method used; empty collects with no money. */
  payments: CollectionPayment[]
  /** Whose drawer it all went into; null means the invoice's branch. */
  branchId: string | null
}

async function collectOrder({
  orderId,
  payments,
  branchId,
}: CollectOrderInput): Promise<Order> {
  const { data } = await apiClient.post<Order>(`/orders/${orderId}/collect`, {
    payments,
    branchId,
  })
  return data
}

export function useCollectOrder() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: collectOrder,
    onSuccess: () => {
      // A pickup records a payment against the shared invoice, so the
      // invoice list is stale too — not just this order's row.
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
    },
  })
}
