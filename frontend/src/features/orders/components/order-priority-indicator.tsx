import { ZapIcon } from 'lucide-react'

/** The urgent mark beside an order number: a lightning bolt, for a rush job. */
export function OrderPriorityIndicator({ isUrgent }: { isUrgent: boolean }) {
  if (!isUrgent) return null

  return (
    <span
      role="img"
      aria-label="Urgent order"
      title="Urgent order"
      className="inline-flex shrink-0 text-warning"
    >
      <ZapIcon className="size-3.5 fill-current" aria-hidden="true" />
    </span>
  )
}
