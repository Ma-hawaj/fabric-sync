import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useListQuery } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import type { MaterialFamilyFormValues } from '../lib/material-family-schema'
import type { MaterialFamily } from '../types/material-family'

const ALL = new URLSearchParams()

/** Every family, unpaginated — backs the family pickers and the families dialog. */
export function useAllMaterialFamilies() {
  return useListQuery<MaterialFamily>({
    endpoint: '/material-families',
    queryKey: 'material-families',
    searchParams: ALL,
  })
}

/**
 * Creates a family, or renames/reprices one. A family's price is every
 * following colour's price, so the material lists and the order form's
 * material lookups are refreshed with it.
 */
export function useSaveMaterialFamily() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      familyId,
      values,
    }: {
      familyId?: string
      values: MaterialFamilyFormValues
    }) => {
      const body = {
        name: values.name.trim(),
        juniorPrice: values.juniorPrice,
        normalPrice: values.normalPrice,
        largePrice: values.largePrice,
      }
      return familyId
        ? (
            await apiClient.patch<MaterialFamily>(
              `/material-families/${familyId}`,
              { ...body, resetOverrides: values.resetOverrides },
            )
          ).data
        : (await apiClient.post<MaterialFamily>('/material-families', body))
            .data
    },
    onSuccess: () => {
      for (const key of [
        'material-families',
        'materials',
        'inventory-material-picker',
        'invoice-order-material',
      ])
        void queryClient.invalidateQueries({ queryKey: [key] })
    },
  })
}
