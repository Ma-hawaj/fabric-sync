import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { colourPricePayload } from '../lib/colour-pricing'
import type { Material } from '../types/inventory'
import type { MaterialEditValues } from '../lib/material-edit-schema'

export function useUpdateMaterial() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      materialId,
      values,
    }: {
      materialId: string
      values: MaterialEditValues
    }) =>
      (
        await apiClient.patch<Material>(`/materials/${materialId}`, {
          name: values.name.trim(),
          unit: values.unit.trim(),
          sku: values.sku.trim() || null,
          ...colourPricePayload(values),
        })
      ).data,
    onSuccess: () => {
      for (const key of [
        'materials',
        'material-groups',
        'material-families',
        'invoice-order-material',
        'orders',
        'invoices',
      ])
        void queryClient.invalidateQueries({ queryKey: [key] })
    },
  })
}
