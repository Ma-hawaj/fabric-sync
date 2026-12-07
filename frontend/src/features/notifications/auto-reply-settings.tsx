import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { NumberField, TextareaField, TextField } from '@/components/form/fields'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  useAutoReply,
  useDisableAutoReply,
  useUpdateAutoReply,
} from './hooks/use-auto-reply'
import { autoReplySchema } from './lib/auto-reply-schema'
import type {
  AutoReplySettings,
  AutoReplyUpdate,
} from './lib/auto-reply-schema'

export function AutoReplySettingsButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Automatic reply
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>WhatsApp automatic reply</DialogTitle>
            <DialogDescription>
              Direct customers who reply to the notification number to your
              shop’s main contact number.
            </DialogDescription>
          </DialogHeader>
          {open && <AutoReplyDialogBody onClose={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

// Mounted only while the dialog is open, so each opening starts from a fresh
// read. Once that read lands the form stays mounted: a background refetch
// (reconnect, a mutation's cache write) must not discard unsaved edits.
function AutoReplyDialogBody({ onClose }: { onClose: () => void }) {
  const query = useAutoReply(true)
  const loaded = query.data !== undefined && query.isFetchedAfterMount
  if (loaded) return <AutoReplyForm settings={query.data} onClose={onClose} />
  if (query.isError)
    return (
      <div role="alert" className="space-y-2">
        <p>Automatic reply settings could not be loaded.</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    )
  return <p>Loading settings…</p>
}

function AutoReplyForm({
  settings,
  onClose,
}: {
  settings: AutoReplySettings
  onClose: () => void
}) {
  const mutation = useUpdateAutoReply()
  const disable = useDisableAutoReply()
  const [problem, setProblem] = useState('')
  // Either request in flight locks both: a Save sent while "Turn off now" is
  // pending could otherwise commit after it and switch replies back on.
  const busy = mutation.isPending || disable.isPending
  const { enabled, message, cooldownHours, maxPerMinute } = settings
  const button = settings.button ?? null
  // Shared submit shape: toast.promise reports the outcome, a failed save
  // keeps the dialog open, and the inline alert repeats the reason.
  async function submit(
    pending: Promise<AutoReplySettings>,
    success: string,
  ): Promise<void> {
    setProblem('')
    toast.promise(pending, {
      loading: 'Saving automatic reply settings…',
      success,
      error: (error) => failureMessage(error),
    })
    try {
      await pending
    } catch (error) {
      setProblem(failureMessage(error))
      return
    }
    onClose()
  }
  function save(value: AutoReplyUpdate) {
    return submit(
      mutation.mutateAsync(value),
      settings.enabled && !value.enabled
        ? 'Automatic replies turned off.'
        : !settings.enabled && value.enabled
          ? 'Automatic replies turned on.'
          : 'Automatic reply settings saved.',
    )
  }
  const form = useForm({
    defaultValues: { enabled, message, cooldownHours, maxPerMinute, button },
    validators: { onSubmit: autoReplySchema },
    onSubmit: async ({ value }) => save(value),
  })
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <p role="status" className="text-sm font-medium">
        Automatic replies are currently {settings.enabled ? 'on' : 'off'}.
      </p>
      {!settings.deliveryConfigured && (
        <p className="text-sm text-muted-foreground">
          Configure and enable WhatsApp delivery before turning on automatic
          replies. You can save the reply text while delivery is unavailable.
        </p>
      )}
      <fieldset disabled={busy} className="space-y-4">
        <form.Field name="enabled">
          {(field) => (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={field.state.value}
                onCheckedChange={field.handleChange}
                disabled={!settings.deliveryConfigured && !settings.enabled}
              />
              Enable automatic replies
            </label>
          )}
        </form.Field>
        <TextareaField form={form} name="message" label="Reply message" />
        <p className="text-xs text-muted-foreground">
          Include your main WhatsApp number or contact link. The same text is
          sent to each customer who messages this number.
        </p>
        <form.Subscribe selector={(state) => state.values.button}>
          {(currentButton) =>
            currentButton ? (
              <div className="space-y-3 rounded-lg border p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Reply button</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => form.setFieldValue('button', null)}
                  >
                    Remove button
                  </Button>
                </div>
                <TextField
                  form={form}
                  name="button.label"
                  label="Button label"
                />
                <TextField
                  form={form}
                  name="button.url"
                  label="Button destination URL"
                />
                <p className="text-xs text-muted-foreground">
                  Use a website link or a WhatsApp link such as
                  https://wa.me/97333112233. WhatsApp supports one link button
                  per automatic reply, a label of up to 20 characters, and reply
                  text of up to 1,024 characters with a button.
                </p>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  form.setFieldValue('button', { label: 'Contact us', url: '' })
                }
              >
                Add button
              </Button>
            )
          }
        </form.Subscribe>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField
            form={form}
            name="cooldownHours"
            label="Hours between replies per customer"
            min={1}
            max={168}
            step={1}
          />
          <NumberField
            form={form}
            name="maxPerMinute"
            label="Maximum replies per minute"
            min={1}
            max={60}
            step={1}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Repeated messages within the cooldown receive no additional reply.
          Turning this off cancels waiting replies; a reply already sending may
          still arrive.
        </p>
      </fieldset>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <DialogFooter className="flex-wrap">
        {settings.enabled && (
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() =>
              void submit(
                disable.mutateAsync(),
                'Automatic replies turned off.',
              )
            }
          >
            Turn off now
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {mutation.isPending ? 'Saving…' : 'Save settings'}
        </Button>
      </DialogFooter>
    </form>
  )
}

// The backend's 400 and 503 messages say exactly what to fix (an invalid
// field, or WhatsApp delivery not configured), so show them as written.
function failureMessage(error: unknown): string {
  if (
    error instanceof ApiError &&
    (error.status === 400 || error.status === 503) &&
    error.message
  )
    return error.message
  return 'Could not save automatic reply settings. Please try again.'
}
