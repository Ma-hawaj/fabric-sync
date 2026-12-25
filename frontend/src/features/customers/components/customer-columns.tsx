import { Link } from '@tanstack/react-router'
import { defineColumns } from '@/lib/define-columns'
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header'
import { RowActions } from '@/components/data-table/row-actions'
import { CustomerLink } from './customer-link'
import type { Customer } from '../types/customers'
import {
  EyeIcon,
  PencilIcon,
  PrinterIcon,
  ReceiptTextIcon,
  RulerIcon,
  ShirtIcon,
} from 'lucide-react'

export const getCustomerColumns = (onPrint: (customer: Customer) => void) =>
  defineColumns<Customer>()([
    {
      accessorKey: 'customerNumber',
      size: 130,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Customer ID" />
      ),
      cell: ({ row }) => (
        <CustomerLink
          customerId={row.original.id}
          className="font-mono font-medium"
        >
          C-{row.getValue<number>('customerNumber')}
        </CustomerLink>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Customer ID',
        placeholder: 'Filter customer number...',
        variant: 'number',
      },
    },
    {
      accessorKey: 'name',
      size: 220,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Name" />
      ),
      cell: ({ row }) => (
        <CustomerLink customerId={row.original.id} className="font-medium">
          {row.getValue('name')}
        </CustomerLink>
      ),
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Name',
        placeholder: 'Filter name...',
        variant: 'text',
      },
    },
    {
      accessorKey: 'mobileNo',
      size: 150,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} label="Phone Number" />
      ),
      cell: ({ row }) => <div>{row.getValue('mobileNo')}</div>,
      enableSorting: true,
      enableColumnFilter: true,
      meta: {
        label: 'Phone Number',
        placeholder: 'Filter phone...',
        variant: 'text',
      },
    },
    {
      id: 'measurementCount',
      header: 'Measurements',
      accessorFn: (customer) => customer.measurements.length,
      meta: { label: 'Measurements', align: 'end' },
      cell: ({ row }) => (
        <div className="text-end tabular-nums">
          {row.original.measurements.length}
        </div>
      ),
      enableSorting: false,
    },
    {
      id: 'invoiceCount',
      header: 'Invoices',
      accessorFn: (customer) => customer.invoices.length,
      meta: { label: 'Invoices', align: 'end' },
      cell: ({ row }) => (
        <div className="text-end tabular-nums">
          {row.original.invoices.length}
        </div>
      ),
      enableSorting: false,
    },
    {
      id: 'actions',
      size: 72,
      meta: { label: 'Actions' },
      header: 'Actions',
      enablePinning: true,
      cell: ({ row }) => {
        const customer = row.original
        const measured = customer.measurements.length > 0
        // Both lists' "All fields" search matches a customer ID exactly.
        const history = { search: `C-${customer.customerNumber}` }
        return (
          <RowActions
            groups={[
              {
                label: 'View & Edit',
                items: [
                  {
                    label: 'View Details',
                    icon: EyeIcon,
                    render: (
                      <Link
                        to="/customers/$customerId"
                        params={{ customerId: customer.id }}
                      />
                    ),
                  },
                  {
                    label: 'Edit Customer',
                    permission: { method: 'PATCH', path: '/customers/:id' },
                    icon: PencilIcon,
                    render: (
                      <Link
                        to="/customers/$customerId/edit"
                        params={{ customerId: customer.id }}
                      />
                    ),
                  },
                ],
              },
              {
                label: 'Measurements',
                items: [
                  {
                    label: measured
                      ? 'Update Measurements'
                      : 'Add Measurements',
                    permission: {
                      method: 'POST',
                      path: '/customers/:id/measurements',
                    },
                    icon: RulerIcon,
                    // A new visit, started from the latest one.
                    render: (
                      <Link
                        to="/customers/$customerId/measurements"
                        params={{ customerId: customer.id }}
                        search={
                          measured ? { from: customer.measurements[0].id } : {}
                        }
                      />
                    ),
                  },
                  {
                    label: 'Print Measurements',
                    icon: PrinterIcon,
                    disabled: !measured,
                    onClick: () => onPrint(customer),
                  },
                ],
              },
              {
                label: 'History',
                items: [
                  {
                    label: 'View Orders',
                    permission: { method: 'GET', path: '/orders' },
                    icon: ShirtIcon,
                    render: <Link to="/orders" search={history} />,
                  },
                  {
                    label: 'View Invoices',
                    permission: { method: 'GET', path: '/invoices' },
                    icon: ReceiptTextIcon,
                    render: <Link to="/invoices" search={history} />,
                  },
                ],
              },
            ]}
          />
        )
      },
    },
  ])
