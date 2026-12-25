import { PermissionGuard } from '@/components/permission-guard'
import { Link } from '@tanstack/react-router'
import {
  ArrowRightLeftIcon,
  BellRingIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  HistoryIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
} from 'lucide-react'
import { defineColumns } from '@/lib/define-columns'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import type { Location } from '@/features/locations/types/location'
import { CURRENCY } from '@/lib/currency'
import { rowFields } from '../lib/product-rows'
import { productTotalStock } from '../types/product'
import type { Product } from '../types/product'
import type { ProductGroup, ProductRow } from '../types/product-group'
import { LowStockBadge } from '@/features/stock/components/low-stock-badge'
import { stockHistorySearch } from '@/features/stock/lib/stock-history'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: CURRENCY,
})

export interface ProductRowHandlers {
  onToggleActive: (product: Product) => void
  isToggling: boolean
  onReorderLevels: (product: Product) => void
  onTransfer: (product: Product) => void
  onEditFamily: (family: ProductGroup) => void
  onAddSize: (family: ProductGroup) => void
}

/**
 * The products table is paged by family, like the inventory: a family row
 * carries the family's price and summed stock and expands to its sizes,
 * which (like a product outside any family) are ordinary product rows.
 * Column ids match the `/product-groups` list spec — `name` sorts by name but
 * searches every size's name and SKU too.
 */
export const getProductColumns = (
  locations: Location[],
  handlers: ProductRowHandlers,
) =>
  defineColumns<ProductRow>()([
    {
      id: 'expand',
      size: 52,
      minSize: 52,
      meta: { label: 'Expand' },
      header: () => <span className="sr-only">Sizes</span>,
      cell: ({ row }) =>
        row.getCanExpand() ? (
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={`${row.getIsExpanded() ? 'Hide' : 'Show'} sizes of ${rowFields(row.original).name}`}
            aria-expanded={row.getIsExpanded()}
            onClick={row.getToggleExpandedHandler()}
          >
            {row.getIsExpanded() ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
        ) : null,
      enableSorting: false,
      enableHiding: false,
    },
    {
      id: 'name',
      accessorFn: (row) => rowFields(row).name,
      size: 240,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => {
        const item = row.original
        if (item.kind === 'family')
          return (
            <button
              type="button"
              onClick={row.getToggleExpandedHandler()}
              className="flex items-baseline gap-2 text-start font-semibold"
            >
              {item.group.name}
              <span className="text-xs font-normal text-muted-foreground">
                {item.group.variantCount === 1
                  ? '1 size'
                  : `${item.group.variantCount} sizes`}
              </span>
            </button>
          )
        const className =
          row.depth > 0
            ? 'ps-4 font-medium text-info hover:underline'
            : 'font-medium text-info hover:underline'
        return (
          <PermissionGuard
            method="PATCH"
            path="/products/:id"
            fallback={
              <span className={row.depth > 0 ? 'ps-4' : undefined}>
                {item.product.name}
              </span>
            }
          >
            <Link
              to="/products/$productId/edit"
              params={{ productId: item.product.id }}
              className={className}
            >
              {item.product.name}
            </Link>
          </PermissionGuard>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Name',
        placeholder: 'Search product, size or SKU...',
        variant: 'text',
      },
    },
    {
      id: 'sku',
      accessorFn: (row) => rowFields(row).sku,
      header: 'SKU',
      cell: ({ row }) => (
        <div className="font-mono text-muted-foreground">
          {rowFields(row.original).sku ??
            (row.original.kind === 'family' ? '' : '—')}
        </div>
      ),
      enableSorting: false,
    },
    {
      // A size with its own price is flagged, since it no longer moves with
      // the family's price.
      id: 'unitPrice',
      accessorFn: (row) => rowFields(row).unitPrice,
      // Wide enough for a four-digit price beside the "Own price" badge.
      size: 176,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Price" />
      ),
      cell: ({ row }) => {
        const item = row.original
        const fields = rowFields(item)
        return (
          <div className="flex items-baseline gap-1.5 font-medium">
            {currencyFormatter.format(fields.unitPrice)}
            {item.kind === 'product' &&
              item.product.familyId &&
              item.product.priceOverridden && (
                <Badge variant="outline" className="font-normal">
                  Own price
                </Badge>
              )}
          </div>
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Price',
        variant: 'range',
        range: [0, 2000],
        unit: CURRENCY,
      },
    },
    {
      id: 'locations',
      accessorFn: (row) => rowFields(row).locations.map((l) => l.location),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Locations" />
      ),
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {rowFields(row.original).locations.map((l) => (
            <Badge key={l.locationId} variant="outline">
              {l.location}
            </Badge>
          ))}
        </div>
      ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Locations',
        placeholder: 'Filter locations...',
        variant: 'multiSelect',
        // The filter matches location names, so option values are names.
        options: locations.map((location) => ({
          label: location.name,
          value: location.name,
        })),
      },
    },
    {
      id: 'totalQuantity',
      accessorFn: (row) => rowFields(row).totalQuantity,
      meta: { label: 'Total Quantity' },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="In Stock" />
      ),
      cell: ({ row }) => (
        <div
          className={
            row.original.kind === 'family' ? 'font-semibold' : undefined
          }
        >
          {row.getValue<number>('totalQuantity')}
        </div>
      ),
      enableSorting: true,
      enableColumnFilter: false,
    },
    {
      // Computed by the server from per-location reorder levels; a family is
      // low when any of its sizes is.
      id: 'lowStock',
      accessorFn: (row) => rowFields(row).lowStock,
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Stock Level" />
      ),
      cell: ({ row }) => {
        const item = row.original
        if (!rowFields(item).lowStock) return null
        return (
          <LowStockBadge
            count={item.kind === 'family' ? item.group.lowStockCount : 1}
          />
        )
      },
      enableSorting: true,
      enableColumnFilter: true,
      meta: { label: 'Low stock', variant: 'boolean' },
    },
    {
      id: 'status',
      accessorFn: (row) => [rowFields(row).isActive ? 'Active' : 'Inactive'],
      size: 96,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Status" />
      ),
      cell: ({ row }) =>
        rowFields(row.original).isActive ? (
          <Badge variant="secondary">Active</Badge>
        ) : (
          <Badge variant="outline" className="text-muted-foreground">
            Inactive
          </Badge>
        ),
      enableSorting: false,
      enableColumnFilter: true,
      meta: {
        label: 'Status',
        placeholder: 'Filter status...',
        variant: 'multiSelect',
        options: [
          { label: 'Active', value: 'active' },
          { label: 'Inactive', value: 'inactive' },
        ],
      },
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const item = row.original
        if (item.kind === 'family') {
          const { group } = item
          return (
            <RowActions
              groups={[
                {
                  label: 'View & Edit',
                  items: [
                    {
                      label: 'Edit Family',
                      permission: {
                        method: 'PATCH',
                        path: '/product-families/:id',
                      },
                      icon: PencilIcon,
                      onClick: () => handlers.onEditFamily(group),
                    },
                    {
                      label: 'Add Size',
                      permission: { method: 'POST', path: '/products' },
                      icon: PlusIcon,
                      onClick: () => handlers.onAddSize(group),
                    },
                  ],
                },
              ]}
            />
          )
        }
        const { product } = item
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    label: 'Edit Product',
                    permission: { method: 'PATCH', path: '/products/:id' },
                    icon: PencilIcon,
                    render: (
                      <Link
                        to="/products/$productId/edit"
                        params={{ productId: product.id }}
                      />
                    ),
                  },
                ],
              },
              {
                label: 'Change Stock',
                items: [
                  {
                    label: 'Move Stock',
                    permission: {
                      method: 'POST',
                      path: '/products/:id/stock/transfer',
                    },
                    icon: ArrowRightLeftIcon,
                    // Nothing to move until some location holds stock.
                    disabled: productTotalStock(product) <= 0,
                    onClick: () => handlers.onTransfer(product),
                  },
                ],
              },
              {
                label: 'Track Stock',
                items: [
                  {
                    label: 'Stock History',
                    permission: { method: 'GET', path: '/stock-movements' },
                    icon: HistoryIcon,
                    render: (
                      <Link
                        to="/stock-movements"
                        search={stockHistorySearch(product)}
                      />
                    ),
                  },
                  {
                    label: 'Reorder Levels',
                    permission: {
                      method: 'PUT',
                      path: '/products/:id/reorder-levels',
                    },
                    icon: BellRingIcon,
                    onClick: () => handlers.onReorderLevels(product),
                  },
                ],
              },
              {
                label: 'Status',
                items: [
                  {
                    label: product.isActive ? 'Deactivate' : 'Activate',
                    permission: { method: 'PATCH', path: '/products/:id' },
                    icon: PowerIcon,
                    disabled: handlers.isToggling,
                    destructive: product.isActive,
                    onClick: () => handlers.onToggleActive(product),
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
