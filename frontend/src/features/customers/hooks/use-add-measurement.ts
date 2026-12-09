import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { toCustomer } from '../types/customers'
import type { Customer } from '../types/customers'
import type { MeasurementDraft } from '../types/measurement-form'
import { measurementPayload } from './use-create-customer'

/**
 * Records a new measurement visit for a customer. Records are never edited in
 * place — orders keep pointing at the snapshot they were cut to — so this is
 * how a customer's measurements are updated: the new visit becomes current.
 */
export function useAddMeasurement(customerId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (measurement: MeasurementDraft): Promise<Customer> => {
      const { data } = await apiClient.post(
        `/customers/${customerId}/measurements`,
        measurementPayload(measurement),
      )
      return toCustomer(data)
    },
    onSuccess: () => {
      // Prefix match: refreshes the list pages and this customer's page.
      void queryClient.invalidateQueries({ queryKey: ['customers'] })
    },
  })
}
