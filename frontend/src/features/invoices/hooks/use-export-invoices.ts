import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { usersQuery } from '@/features/users/hooks/use-users'
import { useListExport } from '@/hooks/use-list-export'
import { invoiceExportSheet } from '../lib/invoice-export'
import type { Invoice } from '../types/invoices'

/** The invoices table's export: every invoice its filters match, one row each. */
export function useExportInvoices() {
  const queryClient = useQueryClient()
  return useListExport<Invoice>({
    endpoint: '/invoices',
    filename: 'invoices',
    toSheet: async (invoices, columns) =>
      invoiceExportSheet(invoices, columns, {
        // The staff list is only asked for when a column needs it.
        staffName: columns.includes('createdBy')
          ? await loadStaffNames(queryClient)
          : () => '',
      }),
  })
}

/**
 * Names come live from the staff directory. When it can't be reached the
 * cells say so, as the table does, rather than losing the whole export.
 */
async function loadStaffNames(queryClient: QueryClient) {
  try {
    const users = await queryClient.fetchQuery(usersQuery)
    const names = new Map(
      users.map((user) => [user.id, user.name.trim() || user.email]),
    )
    return (id: string) => names.get(id) || 'Staff member unavailable'
  } catch {
    return () => 'Staff directory unavailable'
  }
}
