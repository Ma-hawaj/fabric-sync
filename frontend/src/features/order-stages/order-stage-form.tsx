import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { NumberField, TextField } from '@/components/form/fields'
import { SegmentedOptions } from '@/components/form/segmented-options'
import { ApiError } from '@/lib/api'
import { UserAvatar } from '@/features/users/components/user-avatar'
import { useUsers } from '@/features/users/hooks/use-users'
import type { User } from '@/features/users/types/user'
import { useCreateOrderStage } from './hooks/use-create-order-stage'
import { useOrderStages } from './hooks/use-order-stages'
import { useUpdateOrderStage } from './hooks/use-update-order-stage'
import { orderStageFormSchema } from './lib/order-stage-schema'
import {
  createEmptyOrderStageForm,
  orderStageToFormValues,
} from './types/order-stage-form'
import type { OrderStage } from './types/order-stage'

const EVERY_ORDER = 'Every order'
const DELIVERIES_ONLY = 'Only when delivering'
const APPLIES_OPTIONS = [EVERY_ORDER, DELIVERIES_ONLY] as const

export function OrderStageFormPage({ stageId }: { stageId?: string }) {
  const { data: stages = [], isLoading } = useOrderStages()
  const existing = stageId
    ? stages.find((stage) => stage.id === stageId)
    : undefined

  if (stageId && isLoading) {
    return (
      <div className="text-center text-sm text-muted-foreground py-10">
        Loading stage...
      </div>
    )
  }

  if (stageId && !existing) {
    return (
      <div className="text-center text-sm text-muted-foreground py-10">
        That stage could not be found.
      </div>
    )
  }

  // Keyed so the form re-initialises if the underlying stage changes —
  // defaultValues is only read on the first render.
  return <OrderStageForm key={existing?.id ?? 'new'} existing={existing} />
}

function OrderStageForm({ existing }: { existing?: OrderStage }) {
  const navigate = useNavigate()
  const createStage = useCreateOrderStage()
  const updateStage = useUpdateOrderStage()
  const mutation = existing ? updateStage : createStage

  const form = useForm({
    defaultValues: existing
      ? orderStageToFormValues(existing)
      : createEmptyOrderStageForm(),
    validators: { onSubmit: orderStageFormSchema },
    onSubmit: async ({ value }) => {
      const pending = existing
        ? updateStage.mutateAsync({
            id: existing.id,
            name: value.name,
            sortOrder: Number(value.sortOrder),
            requiresDelivery: value.requiresDelivery,
            isActive: value.isActive,
            workerIds: value.workerIds,
          })
        : createStage.mutateAsync(value)

      toast.promise(pending, {
        loading: existing ? 'Saving stage...' : 'Adding stage...',
        success: (stage) =>
          existing ? `${stage.name} was updated.` : `${stage.name} was added.`,
        error: (error) =>
          error instanceof ApiError && error.status === 409
            ? 'A stage with this name already exists.'
            : 'Could not save this stage. Please try again.',
      })

      try {
        await pending
      } catch {
        return
      }
      await navigate({ to: '/order-stages' })
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold leading-tight tracking-tight">
          {existing ? 'Edit Stage' : 'Add Stage'}
        </h1>
        <p className="text-muted-foreground">
          Stages are shared by every order and every repair. Changing this list
          takes effect on work already in progress.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="max-w-xl space-y-6"
      >
        <div className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
          <TextField form={form} name="name" label="Stage Name" />
          <NumberField form={form} name="sortOrder" label="Position" />

          <form.Field name="requiresDelivery">
            {(field) => (
              <Field>
                <FieldLabel htmlFor={field.name}>Applies To</FieldLabel>
                <SegmentedOptions
                  id={field.name}
                  options={APPLIES_OPTIONS}
                  value={field.state.value ? DELIVERIES_ONLY : EVERY_ORDER}
                  onChange={(label) =>
                    field.handleChange(label === DELIVERIES_ONLY)
                  }
                  columns={2}
                />
                <p className="text-xs text-muted-foreground">
                  A delivery stage is skipped automatically on orders produced
                  at the same location the customer collects from.
                </p>
              </Field>
            )}
          </form.Field>

          <form.Field name="workerIds">
            {(field) => (
              <StaffPicker
                id={field.name}
                value={field.state.value}
                onChange={(ids) => field.handleChange(ids)}
              />
            )}
          </form.Field>

          {existing && (
            <form.Field name="isActive">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor={field.name}>Status</FieldLabel>
                  <SegmentedOptions
                    id={field.name}
                    options={['Active', 'Retired']}
                    value={field.state.value ? 'Active' : 'Retired'}
                    onChange={(label) => field.handleChange(label === 'Active')}
                    columns={2}
                  />
                  <p className="text-xs text-muted-foreground">
                    Retired stages drop off the checklist, except on orders that
                    already recorded them.
                  </p>
                </Field>
              )}
            </form.Field>
          )}
        </div>

        <form.Subscribe
          selector={(state) =>
            [state.submissionAttempts, state.isValid] as const
          }
        >
          {([submissionAttempts, isValid]) =>
            submissionAttempts > 0 &&
            !isValid && (
              <p className="text-sm font-medium text-destructive">
                Please fix the highlighted fields before saving.
              </p>
            )
          }
        </form.Subscribe>

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate({ to: '/order-stages' })}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            Save
          </Button>
        </div>
      </form>
    </div>
  )
}

/**
 * The people who can be assigned to this stage — only they appear in the
 * stage's assignee picker on an order. Ids of people no longer in the user
 * directory are dropped on the next save, since they have no checkbox here.
 */
function StaffPicker({
  id,
  value,
  onChange,
}: {
  id: string
  value: string[]
  onChange: (ids: string[]) => void
}) {
  const { data: users = [], isLoading, isError } = useUsers()

  const toggle = (user: User, checked: boolean) => {
    const known = value.filter((userId) =>
      users.some((entry) => entry.id === userId),
    )
    onChange(
      checked
        ? [...known.filter((userId) => userId !== user.id), user.id]
        : known.filter((userId) => userId !== user.id),
    )
  }

  return (
    <Field>
      <FieldLabel id={`${id}-label`}>Who Can Do This Stage</FieldLabel>
      <div
        role="group"
        aria-labelledby={`${id}-label`}
        className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border/60 p-2"
      >
        {isLoading && (
          <p className="px-1 py-2 text-sm text-muted-foreground">
            Loading staff...
          </p>
        )}
        {isError && (
          <p className="px-1 py-2 text-sm text-destructive">
            Could not load staff. Please try again.
          </p>
        )}
        {!isLoading && !isError && users.length === 0 && (
          <p className="px-1 py-2 text-sm text-muted-foreground">
            No staff found.
          </p>
        )}
        {users.map((user) => (
          <label
            key={user.id}
            className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-muted/60"
          >
            <Checkbox
              checked={value.includes(user.id)}
              onCheckedChange={(checked) => toggle(user, checked)}
              aria-label={user.name}
            />
            <UserAvatar user={user} />
            <span className="truncate">{user.name}</span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Only these people appear in this stage&apos;s assignee list. Leave it
        empty and nobody can be assigned to the stage.
      </p>
    </Field>
  )
}
