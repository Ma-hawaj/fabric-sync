import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { BranchDayReport, BranchDayStatus } from '../types/branch-closing'

const QUERY_KEY = 'branch-closing'

/** One branch's day; a blank date means today at the business. */
export function useBranchDay(branchId: string, date: string) {
  return useQuery({
    queryKey: [QUERY_KEY, 'report', branchId, date],
    queryFn: async () => {
      const { data } = await apiClient.get<BranchDayReport>('/branch-closing', {
        params: { branchId, ...(date && { date }) },
      })
      return data
    },
    enabled: Boolean(branchId),
    // Any sale or payment moves these figures, so never show a cached count.
    staleTime: 0,
  })
}

/** Whether the branch can take sales and payments now. */
export function useBranchDayStatus(branchId: string) {
  return useQuery({
    queryKey: [QUERY_KEY, 'status', branchId],
    queryFn: async () => {
      const { data } = await apiClient.get<BranchDayStatus>(
        '/branch-closing/status',
        { params: { branchId } },
      )
      return data
    },
    enabled: Boolean(branchId),
    staleTime: 0,
  })
}

/** Every write on the page: openings, expenses, closing and reopening. */
export function useBranchDayAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ path, body }: { path: string; body: object }) => {
      await apiClient.post(`/branch-closing${path}`, body)
    },
    // A refused write usually means the figures moved, so refresh then too.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [QUERY_KEY] }),
  })
}

export function useSetRequireOpening() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: { branchId: string; requireOpening: boolean }) => {
      await apiClient.patch('/branch-closing/settings', body)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [QUERY_KEY] }),
  })
}
