import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'

/** Dismiss (or restore) an outstanding notification request. A dismissed
 * request leaves the attention queue and stays visible in History. */
export function useNotificationDismissal() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      requestId,
      dismissed,
    }: {
      requestId: string
      dismissed: boolean
    }) => {
      const path = `/notifications/requests/${requestId}/dismissal`
      if (dismissed) await apiClient.post(path)
      else await apiClient.delete(path)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: ['notification-attention'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['notification-attention-summary'],
      })
    },
  })
}
