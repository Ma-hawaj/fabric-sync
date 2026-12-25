import { useBranchDayStatus } from '../hooks/use-branch-closing'

/** Warns, before a sale is entered, that the branch can't save it today. */
export function BranchDayNotice({ branchId }: { branchId: string }) {
  const { data: status } = useBranchDayStatus(branchId)
  if (!status) return null
  const needsOpening = status.requireOpening && !status.openingRecorded
  if (!status.closed && !needsOpening) return null
  return (
    <p
      role="alert"
      className="rounded-lg border border-destructive/40 p-3 text-sm"
    >
      {status.closed
        ? `${status.branchName} is closed for today, so this invoice can't be saved there until a manager reopens the day.`
        : `Save today's opening cash for ${status.branchName} before saving this invoice.`}{' '}
      {/* A new tab, so the invoice being entered isn't lost. */}
      <a
        className="underline underline-offset-4"
        href={`/branch-closing?branchId=${encodeURIComponent(branchId)}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open Branch Closing
      </a>
    </p>
  )
}
