import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { measurementPayload } from '@/features/customers/hooks/use-create-customer'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
import type { PaymentType } from '../types/orders'

export interface RepairItemInput {
  orderId: string
  reason: string
  charge: number
  notes?: string
  measurement?: MeasurementDraft
}

interface CreateRepairsInput {
  items: RepairItemInput[]
  /** Money taken now against the one repair invoice. */
  amountPaid?: number
  paymentType?: PaymentType
  /** The branch handling the repair; its invoice is issued and collected there. */
  branchId?: string
}

export interface CreatedRepairs {
  invoiceId: string
  invoiceNumber: number
  repairIds: string[]
}

async function createRepairs({
  items,
  ...body
}: CreateRepairsInput): Promise<CreatedRepairs> {
  const { data } = await apiClient.post<CreatedRepairs>('/repairs', {
    ...body,
    items: items.map(({ measurement, ...item }) => ({
      ...item,
      ...(measurement ? { measurement: measurementPayload(measurement) } : {}),
    })),
  })
  return data
}

export function useCreateRepair() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: createRepairs,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['orders'] })
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      void queryClient.invalidateQueries({ queryKey: ['repairs'] })
      void queryClient.invalidateQueries({ queryKey: ['customers'] })
    },
  })
}
