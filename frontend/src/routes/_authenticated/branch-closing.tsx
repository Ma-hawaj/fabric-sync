import { createFileRoute } from '@tanstack/react-router'
import { BranchClosingPage } from '@/features/branch-closing/branch-closing'

export const Route = createFileRoute('/_authenticated/branch-closing')({
  staticData: { title: 'Branch Closing' },
  component: BranchClosingPage,
})
