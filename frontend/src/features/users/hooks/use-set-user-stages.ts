import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'

export interface SetUserStagesInput {
  userId: string
  stageIds: string[]
}

async function setUserStages({ userId, stageIds }: SetUserStagesInput) {
  const { data } = await apiClient.put<{
    userId: string
    stageIds: string[]
  }>(`/users/${encodeURIComponent(userId)}/stages`, { stageIds })
  return data
}

/** Replaces the production stages a person can be assigned to. */
export function useSetUserStages() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: setUserStages,
    onSuccess: () => {
      // Each stage's staff list rides on the stage catalog, which also feeds
      // the order assignee pickers.
      void queryClient.invalidateQueries({ queryKey: ['order-stages'] })
    },
  })
}
