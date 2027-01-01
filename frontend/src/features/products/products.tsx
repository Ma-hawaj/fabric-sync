import { PermissionGuard } from '@/components/permission-guard'
import * as React from 'react'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { getExpandedRowModel } from '@tanstack/react-table'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useDataTable } from '@/hooks/use-data-table'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { useAllLocations } from '@/features/locations/hooks/use-locations'
import { useListParams } from '@/hooks/use-list-params'
import { PrintLabelsDialog } from '@/components/barcode/print-labels-dialog'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import { productLabelItem } from './lib/product-label'
import { getProductColumns } from './components/product-columns'
import { ProductFamilyDialog } from './components/product-family-dialog'
import { NewProductDialog } from './components/new-product-dialog'
import { useProductGroups } from './hooks/use-products'
import { groupAsFamily, toProductRows } from './lib/product-rows'
import { useExportProducts } from './hooks/use-export-products'
import { ExportColumnsDialog } from '@/components/export-columns-dialog'
import { PRODUCT_EXPORT_COLUMNS } from './lib/product-export'
import { useUpdateProduct } from './hooks/use-update-product'
import type { Product } from './types/product'
import type { ProductFamily } from './types/product-family'
import type { ProductRow } from './types/product-group'
import { ReorderLevelsDialog } from '@/features/stock/components/reorder-levels-dialog'
import type { ReorderItem } from '@/features/stock/components/reorder-levels-dialog'
import { TransferStockDialog } from '@/features/stock/components/transfer-stock-dialog'
import type { TransferItem } from '@/features/stock/components/transfer-stock-dialog'

export function ProductsPage() {
  // Unfiltered on purpose: this facet lists where stock already sits, so a
  // since-deactivated location should stay selectable here. It comes from its
  // own unpaginated query rather than from the rows on screen, which under
  // server-side paging are only the current page.
  const { data: locations } = useAllLocations()
  const updateProduct = useUpdateProduct()

  const toggleActive = React.useCallback(
    (product: Product) => {
      const pending = updateProduct.mutateAsync({
        id: product.id,
        isActive: !product.isActive,
      })
      toast.promise(pending, {
        loading: product.isActive
          ? `Deactivating ${product.name}...`
          : `Activating ${product.name}...`,
        success: (updated) =>
          updated.isActive
            ? `${updated.name} is on sale again.`
            : `${updated.name} was deactivated and can no longer be sold.`,
        error: 'Could not update this product. Please try again.',
      })
    },
    [updateProduct],
  )

  const navigate = useNavigate()
  const [reorderItem, setReorderItem] = useState<ReorderItem | null>(null)
  const [transferItem, setTransferItem] = useState<TransferItem | null>(null)
  const [editingFamily, setEditingFamily] = useState<ProductFamily | null>(null)
  const [creating, setCreating] = useState(false)
  const [labelProducts, setLabelProducts] = useState<Product[] | null>(null)
  const { user } = useAuth()
  const canEdit = canAccess(user, 'PATCH', '/products/:id')
  const columns = React.useMemo(
    () =>
      getProductColumns(locations, {
        onToggleActive: toggleActive,
        isToggling: updateProduct.isPending,
        onReorderLevels: (product) =>
          setReorderItem({
            kind: 'product',
            id: product.id,
            name: product.name,
            locations: product.locations,
          }),
        onTransfer: (product) =>
          setTransferItem({
            kind: 'product',
            id: product.id,
            name: product.name,
            locations: product.locations,
          }),
        onEditFamily: (group) => setEditingFamily(groupAsFamily(group)),
        onPrintLabels: setLabelProducts,
        onAddSize: (group) =>
          void navigate({
            to: '/products/new',
            search: { familyId: group.id },
          }),
      }),
    [toggleActive, updateProduct.isPending, locations, navigate],
  )

  // Paged by family, like the inventory: one row per family (its sizes
  // ride along as sub-rows, so expanding needs no request) and one per
  // product outside any family.
  const { searchParams } = useListParams({ columns })
  const {
    data: groups,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useProductGroups(searchParams)
  const rows = React.useMemo(() => toProductRows(groups), [groups])
  const exportProducts = useExportProducts()

  const { table } = useDataTable({
    data: rows,
    columns,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    getRowId: (row: ProductRow) => row.id,
    getSubRows: (row: ProductRow) =>
      row.kind === 'family' ? row.variants : undefined,
    getRowCanExpand: (row) =>
      row.original.kind === 'family' && row.original.variants.length > 0,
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
            Products{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Finished goods, pricing and stock by location.
          </p>
        </div>
        <div className="flex gap-2">
          <PermissionGuard method="POST" path="/products">
            <Button onClick={() => setCreating(true)}>
              <PlusIcon className="h-4 w-4" />
              New Product
            </Button>
          </PermissionGuard>
        </div>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="name"
          quickFilter={{ columnId: 'status', allLabel: 'All statuses' }}
          actions={
            <ExportColumnsDialog
              name="products"
              noun={{ one: 'product', other: 'products' }}
              columns={PRODUCT_EXPORT_COLUMNS}
              tableColumns={table
                .getVisibleLeafColumns()
                .map((column) => column.id)}
              total={total}
              grouped
              pending={exportProducts.isPending}
              onExport={(format, picked) =>
                exportProducts.mutateAsync({
                  searchParams,
                  format,
                  columns: picked,
                })
              }
            />
          }
        />
      </DataTable>

      <NewProductDialog open={creating} onOpenChange={setCreating} />

      <ProductFamilyDialog
        family={editingFamily}
        onOpenChange={(open) => !open && setEditingFamily(null)}
      />

      <ReorderLevelsDialog
        item={reorderItem}
        onOpenChange={(open) => !open && setReorderItem(null)}
      />
      <TransferStockDialog
        item={transferItem}
        locations={locations}
        onOpenChange={(open) => !open && setTransferItem(null)}
      />
      <PrintLabelsDialog
        title={
          labelProducts && labelProducts.length > 1
            ? 'Print product labels'
            : 'Print product label'
        }
        items={labelProducts?.map(productLabelItem) ?? null}
        onOpenChange={(open) => !open && setLabelProducts(null)}
        skuPrefix="P"
        saveSku={
          canEdit
            ? async (item, sku) => {
                await updateProduct.mutateAsync({ id: item.id, sku })
              }
            : undefined
        }
      />
    </div>
  )
}
