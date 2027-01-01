import { PermissionGuard } from '@/components/permission-guard'
import { useMemo, useState } from 'react'
import { getExpandedRowModel } from '@tanstack/react-table'
import { LayersIcon, PlusIcon } from 'lucide-react'
import { ExportColumnsDialog } from '@/components/export-columns-dialog'
import { INVENTORY_EXPORT_COLUMNS } from './lib/inventory-export'
import { useDataTable } from '@/hooks/use-data-table'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { getInventoryColumns } from './components/inventory-columns'
import { InventoryDetailsSheet } from './components/inventory-details-sheet'
import { AddStockDialog } from './components/add-stock-dialog'
import type { NewColourTarget } from './components/add-stock-dialog'
import { EditMaterialDialog } from './components/edit-material-dialog'
import { TransferStockDialog } from '@/features/stock/components/transfer-stock-dialog'
import { RemoveStockDialog } from './components/remove-stock-dialog'
import { FamilyFormDialog } from './components/family-form-dialog'
import { NewMaterialDialog } from './components/new-material-dialog'
import { ReorderLevelsDialog } from '@/features/stock/components/reorder-levels-dialog'
import type { ReorderItem } from '@/features/stock/components/reorder-levels-dialog'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { useListParams } from '@/hooks/use-list-params'
import { PrintLabelsDialog } from '@/components/barcode/print-labels-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { useUpdateMaterial } from './hooks/use-update-material'
import { materialLabelItem, materialWithSku } from './lib/material-label'
import { useInventoryGroups } from './hooks/use-inventory'
import { useExportInventory } from './hooks/use-export-inventory'
import { groupAsFamily, toInventoryRows } from './lib/inventory-rows'
import type { InventoryRow, Material } from './types/inventory'
import type { MaterialFamily } from './types/material-family'

export function InventoryPage() {
  // Unfiltered on purpose: this facet lists where stock already sits, so a
  // since-deactivated location should stay selectable here.
  const { data: locations } = useAllLocations()
  const [addStockOpen, setAddStockOpen] = useState(false)
  const [addStockMaterial, setAddStockMaterial] = useState<Material | null>(
    null,
  )
  const [addColourTo, setAddColourTo] = useState<NewColourTarget | null>(null)
  const [selectedMaterial, setSelectedMaterial] = useState<Material | null>(
    null,
  )
  const [removeMaterial, setRemoveMaterial] = useState<Material | null>(null)
  const [editMaterial, setEditMaterial] = useState<Material | null>(null)
  const [transferMaterial, setTransferMaterial] = useState<Material | null>(
    null,
  )
  const [editFamily, setEditFamily] = useState<MaterialFamily | null>(null)
  const [newMaterialOpen, setNewMaterialOpen] = useState(false)
  const [reorderItem, setReorderItem] = useState<ReorderItem | null>(null)
  const [labelMaterials, setLabelMaterials] = useState<Material[] | null>(null)
  const updateMaterial = useUpdateMaterial()
  const { user } = useAuth()
  const canEditMaterials = canAccess(user, 'PATCH', '/materials/:id')

  const columns = useMemo(
    () =>
      getInventoryColumns(locations, {
        onViewStock: setSelectedMaterial,
        onReorderLevels: (material) =>
          setReorderItem({
            kind: 'material',
            id: material.id,
            name: material.name,
            unit: material.unit,
            locations: material.locations,
          }),
        onEdit: setEditMaterial,
        onTransfer: setTransferMaterial,
        onRemoveStock: setRemoveMaterial,
        onAddStock: (material) => {
          setAddColourTo(null)
          setAddStockMaterial(material)
          setAddStockOpen(true)
        },
        onEditFamily: (group) => setEditFamily(groupAsFamily(group)),
        onPrintLabels: setLabelMaterials,
        onAddColour: (group) => {
          setAddStockMaterial(null)
          setAddColourTo({
            familyId: group.id,
            familyName: group.name,
            unit: group.unit,
          })
          setAddStockOpen(true)
        },
      }),
    [locations],
  )

  const { searchParams } = useListParams({ columns })
  const {
    data: groups,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useInventoryGroups(searchParams)
  const rows = useMemo(() => toInventoryRows(groups), [groups])
  const exportInventory = useExportInventory()

  // Paged by family: a family row expands to its colours as sub-rows in the
  // same columns. The colours arrive with the page, so expanding is instant.
  const { table } = useDataTable({
    data: rows,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (row: InventoryRow) => row.id,
    getSubRows: (row: InventoryRow) =>
      row.kind === 'family' ? row.colours : undefined,
    getRowCanExpand: (row) =>
      row.original.kind === 'family' && row.original.colours.length > 0,
    getExpandedRowModel: getExpandedRowModel(),
    initialState: { columnPinning: { right: ['actions'] } },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Inventory{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Fabric families and their colours, across all locations.
          </p>
        </div>
        <div className="flex gap-2">
          <PermissionGuard method="POST" path="/materials">
            <Button variant="outline" onClick={() => setNewMaterialOpen(true)}>
              <LayersIcon className="h-4 w-4" />
              New Material
            </Button>
          </PermissionGuard>
          <PermissionGuard method="POST" path="/materials/:id/stock">
            <Button
              onClick={() => {
                setAddStockMaterial(null)
                setAddColourTo(null)
                setAddStockOpen(true)
              }}
            >
              <PlusIcon className="h-4 w-4" />
              Receive Stock
            </Button>
          </PermissionGuard>
        </div>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="name"
          actions={
            <ExportColumnsDialog
              name="inventory"
              noun={{ one: 'material', other: 'materials' }}
              columns={INVENTORY_EXPORT_COLUMNS}
              tableColumns={table
                .getVisibleLeafColumns()
                .map((column) => column.id)}
              total={total}
              grouped
              pending={exportInventory.isPending}
              onExport={(format, picked) =>
                exportInventory.mutateAsync({
                  searchParams,
                  format,
                  columns: picked,
                })
              }
            />
          }
        />
      </DataTable>

      <AddStockDialog
        open={addStockOpen}
        onOpenChange={setAddStockOpen}
        material={addStockMaterial}
        colourOf={addColourTo}
        mode={addStockMaterial || addColourTo ? undefined : 'existing'}
      />

      <NewMaterialDialog
        open={newMaterialOpen}
        onOpenChange={setNewMaterialOpen}
      />

      <FamilyFormDialog
        family={editFamily}
        onOpenChange={(open) => !open && setEditFamily(null)}
      />

      <InventoryDetailsSheet
        material={selectedMaterial}
        onOpenChange={(open) => !open && setSelectedMaterial(null)}
      />

      <EditMaterialDialog
        material={editMaterial}
        onOpenChange={(open) => !open && setEditMaterial(null)}
      />
      <TransferStockDialog
        item={
          transferMaterial && {
            kind: 'material',
            id: transferMaterial.id,
            name: transferMaterial.name,
            unit: transferMaterial.unit,
            locations: transferMaterial.locations,
          }
        }
        locations={locations}
        onOpenChange={(open) => !open && setTransferMaterial(null)}
      />
      <RemoveStockDialog
        material={removeMaterial}
        onOpenChange={(open) => !open && setRemoveMaterial(null)}
      />
      <ReorderLevelsDialog
        item={reorderItem}
        onOpenChange={(open) => !open && setReorderItem(null)}
      />
      <PrintLabelsDialog
        title={
          labelMaterials && labelMaterials.length > 1
            ? 'Print fabric labels'
            : 'Print fabric label'
        }
        items={labelMaterials?.map(materialLabelItem) ?? null}
        onOpenChange={(open) => !open && setLabelMaterials(null)}
        skuPrefix="F"
        saveSku={
          canEditMaterials
            ? async (item, sku) => {
                const material = labelMaterials?.find(
                  (row) => row.id === item.id,
                )
                if (!material) throw new Error('Material not found.')
                await updateMaterial.mutateAsync({
                  materialId: material.id,
                  values: materialWithSku(material, sku),
                })
              }
            : undefined
        }
      />
    </div>
  )
}
