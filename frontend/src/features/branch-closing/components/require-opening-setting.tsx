import { PermissionGuard } from '@/components/permission-guard'
import { Checkbox } from '@/components/ui/checkbox'
import {
  useBranchDayStatus,
  useSetRequireOpening,
} from '../hooks/use-branch-closing'
import { submitDayAction } from '../lib/submit-day-action'

/** A manager's per-branch switch; off unless turned on. */
export function RequireOpeningSetting({ branchId }: { branchId: string }) {
  return (
    <PermissionGuard method="PATCH" path="/branch-closing/settings">
      <Setting branchId={branchId} />
    </PermissionGuard>
  )
}

function Setting({ branchId }: { branchId: string }) {
  const { data: status } = useBranchDayStatus(branchId)
  const mutation = useSetRequireOpening()
  if (!status) return null
  return (
    <label className="flex items-start gap-3 rounded-xl border bg-card p-5 text-sm">
      <Checkbox
        checked={status.requireOpening}
        disabled={mutation.isPending}
        onCheckedChange={(checked) =>
          void submitDayAction(
            mutation.mutateAsync({ branchId, requireOpening: checked }),
            {
              loading: 'Saving...',
              success: checked
                ? 'Opening cash is now required before trading.'
                : 'Opening cash is no longer required before trading.',
            },
          )
        }
      />
      <span>
        <span className="font-medium">Require opening cash before trading</span>
        <span className="block text-muted-foreground">
          {status.branchName} can&rsquo;t record sales, payments or refunds
          until the day&rsquo;s opening cash is saved.
        </span>
      </span>
    </label>
  )
}
