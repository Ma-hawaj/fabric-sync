import { useForm } from '@tanstack/react-form'
import { TextareaField } from '@/components/form/fields'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useBranchDayAction } from '../hooks/use-branch-closing'
import { reasonSchema } from '../lib/branch-closing-schema'
import { submitDayAction } from '../lib/submit-day-action'

/** A manager's change that is kept with its reason: voiding, reopening. */
export function ReasonDialog({
  title,
  description,
  path,
  confirm,
  messages,
  onClose,
}: {
  title: string
  description: string
  path: string
  confirm: string
  messages: { loading: string; success: string }
  onClose: () => void
}) {
  const mutation = useBranchDayAction()
  const form = useForm({
    defaultValues: { reason: '' },
    validators: { onSubmit: reasonSchema },
    onSubmit: async ({ value }) => {
      const pending = mutation.mutateAsync({
        path,
        body: { reason: value.reason.trim() },
      })
      if (await submitDayAction(pending, messages)) onClose()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <fieldset disabled={mutation.isPending} className="space-y-4">
            <TextareaField form={form} name="reason" label="Reason" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">{confirm}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
