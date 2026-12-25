import { useMutation } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { NotificationDraft } from '../types'

interface AddRecipientInput {
  id: string
  previewVersion: string
  mobile: string
}

async function addRecipient({ id, ...body }: AddRecipientInput) {
  return (
    await apiClient.post<NotificationDraft>(
      `/notifications/${id}/recipients`,
      body,
    )
  ).data
}

export function useAddNotificationRecipient() {
  return useMutation({ mutationFn: addRecipient })
}
