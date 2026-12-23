import type { ColumnDef } from '@tanstack/react-table'

/**
 * The toolbar's "search everything" field: a hidden column whose only job is
 * to carry a filter. The server decides what it matches (`ColumnKind::Search`
 * in `backend/src/list/`): a prefixed reference like `INV-12` exactly, a bare
 * number in every numbered field and — from four digits — the phone numbers,
 * and anything else against the names.
 *
 * It renders nothing, can't be sorted, and stays out of the column menu; a
 * page still lists it as hidden in its `columnVisibility`.
 */
export function searchColumn<TData>(placeholder: string) {
  return {
    id: 'search',
    accessorFn: () => '',
    header: () => null,
    cell: () => null,
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: true,
    meta: {
      label: 'All fields',
      placeholder,
      variant: 'text',
      // What the server's search answers; emptiness means nothing here.
      operators: ['iLike', 'notILike', 'eq', 'ne'],
    },
  } as const satisfies ColumnDef<TData, string>
}
