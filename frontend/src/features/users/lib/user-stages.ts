import type { OrderStage } from '@/features/order-stages/types/order-stage'

/** The stages a person is on the staff list of, in checklist order. */
export function stagesForUser(
  stages: readonly OrderStage[],
  userId: string,
): OrderStage[] {
  return stages
    .filter((stage) => stage.workerIds.includes(userId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
}

/**
 * The stages the edit dialog offers: every active stage, plus any retired one
 * the person is still on — otherwise saving would silently drop it.
 */
export function editableStages(
  stages: readonly OrderStage[],
  userId: string,
): OrderStage[] {
  return stages
    .filter((stage) => stage.isActive || stage.workerIds.includes(userId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
}
