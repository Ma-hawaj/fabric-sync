import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { CollectionPayment } from '../lib/split-payments'
import type { PaymentType } from '../types/invoices'

interface CollectInvoiceInput {
  invoiceId: string
  /** One per method used, adding up to the balance; empty when nothing is owed. */
  payments: CollectionPayment[]
  /** Whose drawer it all went into; null means the invoice's branch. */
  branchId: string | null
}

interface CollectedInvoice {
  id: string
  paymentStatus: string
  amountPaid: number
  balanceDue: number
  paymentMethod: PaymentType | null
  collected: boolean
}

async function collectInvoice({
  invoiceId,
  payments,
  branchId,
}: CollectInvoiceInput): Promise<CollectedInvoice> {
  const { data } = await apiClient.post<CollectedInvoice>(
    `/invoices/${invoiceId}/collect`,
    { payments, branchId },
  )
  return data
}

export function useCollectInvoice() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: collectInvoice,
    onSuccess: () => {
      // Settles every order on the invoice at once, so both lists are stale.
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
    },
  })
}
