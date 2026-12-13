import * as React from 'react'
import type { Table } from '@tanstack/react-table'

import { DataTableQuickFilters } from '@/components/data-table/data-table-quick-filters'
import { ORDER_PRESETS, stagePresets } from '../lib/order-presets'
import type { OrderPreset } from '../lib/order-presets'
import { stageColor } from '../lib/stage-colors'
import type { Order } from '../types/orders'

interface CatalogStage {
  id: string
  name: string
  sortOrder: number
  isActive: boolean
}

const groups = [
  ORDER_PRESETS.filter((preset) => preset.group === 'production'),
  ORDER_PRESETS.filter((preset) => preset.group === 'front-desk'),
]

/**
 * The preset chips above the orders table: the fixed presets on one row and,
 * beneath them, one "up to this stage" chip per active production stage,
 * carrying that stage's colour.
 */
export function OrderQuickFilters({
  table,
  stages = [],
}: {
  table: Table<Order>
  /** The stage catalog, for the stage row. */
  stages?: CatalogStage[]
}) {
  const rows = React.useMemo(
    () => [
      { id: 'stage', label: 'Up to stage', presets: stagePresets(stages) },
    ],
    [stages],
  )
  return (
    <DataTableQuickFilters<Order, OrderPreset>
      table={table}
      queryName="orders"
      endpoint="/orders"
      allLabel="All orders"
      noun={{ one: 'order', other: 'orders' }}
      groups={groups}
      rows={rows}
      chipDot={(preset) =>
        preset.stageName === undefined
          ? undefined
          : stageColor(preset.stageName, stages).dot
      }
    />
  )
}
