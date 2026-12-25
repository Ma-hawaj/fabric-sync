import { toast } from 'sonner'
import { ApiError } from '@/lib/api'

/** Runs one write with its toasts; resolves to whether it was saved. */
export async function submitDayAction(
  pending: Promise<void>,
  messages: { loading: string; success: string },
): Promise<boolean> {
  toast.promise(pending, {
    ...messages,
    // The server's refusals say what to do next.
    error: (error) =>
      error instanceof ApiError && [400, 403, 404, 409].includes(error.status)
        ? error.message
        : 'Could not confirm the save. Refresh and check before trying again.',
  })
  try {
    await pending
    return true
  } catch {
    return false
  }
}
