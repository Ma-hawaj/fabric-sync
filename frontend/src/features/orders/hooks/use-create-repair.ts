import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { measurementPayload } from '@/features/customers/hooks/use-create-customer'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
import type { PaymentType } from '../types/orders'
import { invalidateRepairs } from './invalidate-repairs'

export interface RepairItemInput {
  /** The garment: a tailored order or a sold product line, never both. */
  orderId?: string
  productItemId?: string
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
  /** Who it is for, when a premade item's sale doesn't name one customer. */
  customerId?: string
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
      invalidateRepairs(queryClient)
      void queryClient.invalidateQueries({ queryKey: ['customers'] })
    },
  })
}
