import { useQueries } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'

/**
 * Loads each attachment a preview sends: the one invoice PDF, or a pickup
 * notice's separate card per recipient.
 */
export function useNotificationDocuments(artifactIds: string[]) {
  return useQueries({
    queries: artifactIds.map((artifactId) => ({
      queryKey: ['notification-document', artifactId],
      queryFn: async () =>
        (
          await apiClient.get<Blob>(`/documents/${artifactId}/content`, {
            responseType: 'blob',
          })
        ).data,
      staleTime: Infinity,
      gcTime: 0,
    })),
  })
}
