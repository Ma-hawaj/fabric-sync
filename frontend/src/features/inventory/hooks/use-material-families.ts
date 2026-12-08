import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ListResponse } from '@/hooks/use-list-query'
import { apiClient } from '@/lib/api'
import type { MaterialFamilyFormValues } from '../lib/material-family-schema'
import { newFamilyPayload } from '../lib/new-family-schema'
import type { NewFamilyFormValues } from '../lib/new-family-schema'
import type { MaterialFamily } from '../types/material-family'

/**
 * One family by id — the price a family colour follows, shown beside the
 * family picker. There can be hundreds of families, so the picker itself
 * searches the server rather than loading them all.
 */
export function useMaterialFamily(familyId: string) {
  return useQuery({
    queryKey: ['material-families', 'one', familyId],
    enabled: Boolean(familyId),
    queryFn: async (): Promise<MaterialFamily | null> => {
      const filters = JSON.stringify([
        { id: 'id', value: familyId, variant: 'text', operator: 'eq' },
      ])
      const response = await apiClient.get<ListResponse<MaterialFamily>>(
        `/material-families?${new URLSearchParams({ filters })}`,
      )
      return response.data.data[0] ?? null
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
  })
}

/**
 * Creates a family, or renames/reprices one. A family's price is every
 * following colour's price, so the material lists and the order form's
 * material lookups are refreshed with it.
 */
export function useSaveMaterialFamily() {
  const refresh = useRefreshAfterFamilyChange()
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
    onSuccess: refresh,
  })
}

/** Creates a family and its colours (with their opening stock) in one go. */
export function useCreateFamilyWithColours() {
  const refresh = useRefreshAfterFamilyChange()
  return useMutation({
    mutationFn: async (values: NewFamilyFormValues) =>
      (
        await apiClient.post<MaterialFamily>(
          '/material-families',
          newFamilyPayload(values),
        )
      ).data,
    onSuccess: refresh,
  })
}

function useRefreshAfterFamilyChange() {
  const queryClient = useQueryClient()
  return () => {
    for (const key of [
      'material-families',
      // The family picker's server-searched pages, so a new or renamed
      // family shows up there straight away.
      'material-family-picker',
      'materials',
      'material-groups',
      'inventory-material-picker',
      'invoice-order-material',
    ])
      void queryClient.invalidateQueries({ queryKey: [key] })
  }
}
