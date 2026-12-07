import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type {
  AutoReplySettings,
  AutoReplyUpdate,
} from '../lib/auto-reply-schema'

const queryKey = ['whatsapp-auto-reply']

export function useAutoReply(open: boolean) {
  return useQuery({
    queryKey,
    queryFn: async () =>
      (await apiClient.get<AutoReplySettings>('/notifications/auto-reply'))
        .data,
    enabled: open,
    // Deliberately 0, not the house 5 minutes: the dialog waits for a read made
    // after it opens (`isFetchedAfterMount`), so another manager's change is
    // never edited over from a stale copy.
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
}

export function useUpdateAutoReply() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: AutoReplyUpdate) =>
      (
        await apiClient.put<AutoReplySettings>(
          '/notifications/auto-reply',
          input,
        )
      ).data,
    onSuccess: () => void client.invalidateQueries({ queryKey }),
  })
}

export function useDisableAutoReply() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async () =>
      (
        await apiClient.post<AutoReplySettings>(
          '/notifications/auto-reply/disable',
        )
      ).data,
    onSuccess: () => void client.invalidateQueries({ queryKey }),
  })
}
