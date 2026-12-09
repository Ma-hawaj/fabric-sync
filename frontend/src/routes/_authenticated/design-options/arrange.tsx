import { createFileRoute } from '@tanstack/react-router'
import { DesignOptionsArrangePage } from '@/features/design-options/design-options-arrange'

export const Route = createFileRoute('/_authenticated/design-options/arrange')({
  staticData: { title: 'Arrange' },
  component: DesignOptionsArrangePage,
})
