import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ListResponse } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import { newProductFamilyPayload } from '../lib/new-product-family-schema'
import type { NewProductFamilyFormValues } from '../lib/new-product-family-schema'
import type { ProductFamily } from '../types/product-family'

/** One family by id — the price a following variant sells at. */
export function useProductFamily(familyId: string) {
  return useQuery({
    queryKey: ['product-families', 'one', familyId],
    enabled: Boolean(familyId),
    queryFn: async (): Promise<ProductFamily | null> => {
      const filters = JSON.stringify([
        { id: 'id', value: familyId, variant: 'text', operator: 'eq' },
      ])
      const response = await apiClient.get<ListResponse<ProductFamily>>(
        `/product-families?${new URLSearchParams({ filters })}`,
      )
      return response.data.data[0] ?? null
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}

export interface ProductFamilyValues {
  name: string
  unitPrice: number | ''
  resetOverrides: boolean
}

/**
 * Creates a family, or renames/reprices one. Its price is every following
 * variant's price, so products and the packages that list them refresh too.
 */
export function useSaveProductFamily() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      familyId,
      values,
    }: {
      familyId?: string
      values: ProductFamilyValues
    }) => {
      const body = {
        name: values.name.trim(),
        unitPrice: values.unitPrice === '' ? 0 : values.unitPrice,
      }
      return familyId
        ? (
            await apiClient.patch<ProductFamily>(
              `/product-families/${familyId}`,
              { ...body, resetOverrides: values.resetOverrides },
            )
          ).data
        : (await apiClient.post<ProductFamily>('/product-families', body)).data
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['product-families'] })
      void queryClient.invalidateQueries({ queryKey: ['products'] })
      void queryClient.invalidateQueries({ queryKey: ['packages'] })
    },
  })
}

/** Creates a family and its sizes (with their opening stock) in one go. */
export function useCreateProductFamilyWithSizes() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: NewProductFamilyFormValues) =>
      (
        await apiClient.post<ProductFamily>(
          '/product-families',
          newProductFamilyPayload(values),
        )
      ).data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['product-families'] })
      void queryClient.invalidateQueries({ queryKey: ['products'] })
    },
  })
}
