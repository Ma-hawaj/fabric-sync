import * as React from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useUsers } from '@/features/users/hooks/use-users'
import { UserAvatar } from '@/features/users/components/user-avatar'
import { useOrderStages } from '@/features/order-stages/hooks/use-order-stages'
import { assignableUsers } from '../lib/order-tracking'
import { useSetAssignee } from '../hooks/use-set-assignee'
import type { Order, OrderStageEntry } from '../types/orders'

// Base UI's Select reserves the empty string, so "nobody assigned" needs a
// real sentinel value rather than ''.
const UNASSIGNED = '__unassigned__'

/**
 * Who's assigned to one stage of one order. Offers only the stage's staff
 * list (set per person on the Users page); used by the tracking panel's
 * checklist and the orders table's Next step cell.
 */
export function StageAssigneePicker({
  order,
  stage,
  className,
}: {
  order: Order
  stage: OrderStageEntry
  className?: string
}) {
  const { data: users = [] } = useUsers()
  const { data: catalog = [] } = useOrderStages()
  const setAssignee = useSetAssignee()

  const workerIds = React.useMemo(
    () => catalog.find((entry) => entry.id === stage.stageId)?.workerIds ?? [],
    [catalog, stage.stageId],
  )
  const options = React.useMemo(
    () =>
      assignableUsers(users, workerIds, stage.assigneeId).map((user) => ({
        value: user.id,
        label: user.name,
        user,
      })),
    [users, workerIds, stage.assigneeId],
  )
  const noStaff = options.length === 0 && !stage.assigneeId

  const handleChange = async (value: string) => {
    const assigneeId = value === UNASSIGNED ? undefined : value
    const pending = setAssignee.mutateAsync({
      orderId: order.id,
      stageId: stage.stageId,
      assigneeId,
    })
    toast.promise(pending, {
      loading: 'Updating assignee...',
      success: assigneeId
        ? `${stage.name} assigned to ${options.find((option) => option.value === assigneeId)?.label ?? 'someone'}.`
        : `${stage.name} was unassigned.`,
      error: 'Could not update the assignee. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
  }

  if (noStaff) {
    return (
      <span
        className="px-2 text-xs text-muted-foreground"
        title={`Nobody can do ${stage.name} yet. Choose who can do it on the Users page.`}
      >
        No staff set up
      </span>
    )
  }

  return (
    <Select
      items={[{ value: UNASSIGNED, label: 'Unassigned' }, ...options]}
      value={stage.assigneeId ?? UNASSIGNED}
      onValueChange={(value) => void handleChange(value ?? UNASSIGNED)}
    >
      <SelectTrigger
        id={`assignee-${order.id}-${stage.stageId}`}
        size="sm"
        aria-label={`${stage.name} assignee`}
        className={cn('h-8 w-auto max-w-[9rem]', className)}
      >
        <SelectValue placeholder="Unassigned" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
        {options.map((option) => {
          // The trigger mirrors the selected item's content in a ~9rem
          // clamp, so items stay avatar + name only; email, roles and
          // groups ride along as a hover tooltip instead.
          const details = [
            option.user.email,
            ...option.user.roles,
            ...option.user.groups,
          ].filter(Boolean)
          return (
            <SelectItem
              key={option.value}
              value={option.value}
              title={details.length > 0 ? details.join(' · ') : undefined}
            >
              <UserAvatar user={option.user} />
              <span className="truncate">{option.label}</span>
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}
