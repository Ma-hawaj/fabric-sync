import { TriangleAlertIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'

/** Shown wherever an item is at or below a reorder level at some location. */
export function LowStockBadge({ count }: { count?: number }) {
  return (
    <Badge
      variant="outline"
      className="gap-1 border-warning/40 text-warning"
      title="At or below a reorder level"
    >
      <TriangleAlertIcon className="size-3" />
      {count && count > 1 ? `${count} low` : 'Low stock'}
    </Badge>
  )
}
