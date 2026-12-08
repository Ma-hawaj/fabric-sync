import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { OrderStage } from '@/features/order-stages/types/order-stage'
import { useSetUserStages } from '../hooks/use-set-user-stages'
import { editableStages } from '../lib/user-stages'
import type { User } from '../types/user'

interface UserStagesDialogProps {
  user: User
  stages: OrderStage[]
  onClose: () => void
}

/** Picks the production stages a person can be assigned to on orders. */
export function UserStagesDialog({
  user,
  stages,
  onClose,
}: UserStagesDialogProps) {
  const setUserStages = useSetUserStages()
  const options = editableStages(stages, user.id)
  const [selected, setSelected] = useState<string[]>(() =>
    options
      .filter((stage) => stage.workerIds.includes(user.id))
      .map((stage) => stage.id),
  )

  const toggle = (stageId: string, checked: boolean) =>
    setSelected((current) =>
      checked
        ? [...current.filter((id) => id !== stageId), stageId]
        : current.filter((id) => id !== stageId),
    )

  const save = async () => {
    const pending = setUserStages.mutateAsync({
      userId: user.id,
      stageIds: selected,
    })
    toast.promise(pending, {
      loading: 'Saving stages...',
      success: `${user.name}'s stages were updated.`,
      error: 'Could not save the stages. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !setUserStages.isPending && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Stages for {user.name}</DialogTitle>
          <DialogDescription>
            {user.name} can be assigned to the stages ticked here. A stage with
            nobody on it can&apos;t be assigned.
          </DialogDescription>
        </DialogHeader>

        <div
          role="group"
          aria-label="Stages"
          className="max-h-80 space-y-1 overflow-y-auto"
        >
          {options.length === 0 && (
            <p className="py-2 text-sm text-muted-foreground">
              No stages set up yet.
            </p>
          )}
          {options.map((stage) => (
            <label
              key={stage.id}
              className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-muted/60"
            >
              <Checkbox
                checked={selected.includes(stage.id)}
                onCheckedChange={(checked) => toggle(stage.id, checked)}
                aria-label={stage.name}
              />
              <span className="truncate">{stage.name}</span>
              {!stage.isActive && (
                <Badge variant="outline" className="text-muted-foreground">
                  Retired
                </Badge>
              )}
            </label>
          ))}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={setUserStages.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={setUserStages.isPending}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
