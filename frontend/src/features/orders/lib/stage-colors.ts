import { COMPLETED, NOT_STARTED } from './order-tracking'

/**
 * Colours for production stages. A stage takes one of the six `--stage-N`
 * theme colours (styles.css) by its position in the active checklist, cycling
 * past six, so a stage staff add or reorder picks up a colour with no setup.
 * The states either side of the checklist keep the house semantics: nothing
 * started is neutral, finished is success, and a closed order is muted.
 *
 * Class strings are written out in full so Tailwind can find them.
 */
const PALETTE = [
  { badge: 'border-stage-1/25 bg-stage-1/10 text-stage-1', dot: 'bg-stage-1' },
  { badge: 'border-stage-2/25 bg-stage-2/10 text-stage-2', dot: 'bg-stage-2' },
  { badge: 'border-stage-3/25 bg-stage-3/10 text-stage-3', dot: 'bg-stage-3' },
  { badge: 'border-stage-4/25 bg-stage-4/10 text-stage-4', dot: 'bg-stage-4' },
  { badge: 'border-stage-5/25 bg-stage-5/10 text-stage-5', dot: 'bg-stage-5' },
  { badge: 'border-stage-6/25 bg-stage-6/10 text-stage-6', dot: 'bg-stage-6' },
] as const

const NEUTRAL = {
  badge: 'border-muted-foreground/20 bg-card text-muted-foreground',
  dot: 'bg-muted-foreground/50',
}
const DONE = {
  badge: 'border-success/25 bg-success/10 text-success',
  dot: 'bg-success',
}

export interface StageColor {
  badge: string
  dot: string
}

interface CatalogStage {
  name: string
  sortOrder: number
  isActive: boolean
}

/** The active stages in checklist order — the order colours are handed out. */
export function checklistOrder<T extends CatalogStage>(stages: T[]): T[] {
  return stages
    .filter((stage) => stage.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
}

/** The colour for a Stage label as the orders table shows it. */
export function stageColor(label: string, stages: CatalogStage[]): StageColor {
  if (label === COMPLETED) return DONE
  if (label === NOT_STARTED) return NEUTRAL
  const index = checklistOrder(stages).findIndex(
    (stage) => stage.name === label,
  )
  // Cancelled, Returned, and a stage retired since the order reached it.
  if (index < 0) return NEUTRAL
  return PALETTE[index % PALETTE.length]
}
