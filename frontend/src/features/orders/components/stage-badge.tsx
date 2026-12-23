import { Badge } from '@/components/ui/badge'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import { cn } from '@/lib/utils'
import { stageColor } from '../lib/stage-colors'

/** An order's current stage, in that stage's colour. */
export function StageBadge({
  label,
  className,
}: {
  label: string
  className?: string
}) {
  // The catalog is already cached by the page that lists orders.
  const { data: stages } = useOrderStages()
  return (
    <Badge
      variant="outline"
      className={cn(stageColor(label, stages).badge, className)}
    >
      {label}
    </Badge>
  )
}
