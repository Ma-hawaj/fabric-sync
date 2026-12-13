import { useListExport } from '@/hooks/use-list-export'
import { inventoryExportSheet } from '../lib/inventory-export'
import type { MaterialGroup } from '../types/inventory'

/** The inventory table's export: every colour and ungrouped material it matches. */
export function useExportInventory() {
  return useListExport<MaterialGroup>({
    endpoint: '/material-groups',
    filename: 'inventory',
    toSheet: inventoryExportSheet,
  })
}
