import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { DesignOption } from '../types/design-option'

// Every option in the category, retired ones included, in picker order. The
// server renumbers them 1..n and answers 409 if the list no longer matches
// the category (someone added an option meanwhile).
export interface ReorderDesignOptionsInput {
  category: string
  ids: string[]
}

async function reorderDesignOptions(
  input: ReorderDesignOptionsInput,
): Promise<DesignOption[]> {
  const { data } = await apiClient.put<DesignOption[]>(
    '/design-options/order',
    input,
  )
  return data
}

export function useReorderDesignOptions() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: reorderDesignOptions,
    onSettled: () => {
      // Settled, not success: a 409 means the cached catalog is stale too.
      void queryClient.invalidateQueries({ queryKey: ['design-options'] })
    },
  })
}
