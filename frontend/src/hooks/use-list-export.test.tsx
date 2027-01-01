import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NoExportColumnsError } from '@/lib/export-columns'
import { downloadSheet } from '@/lib/sheet-export'
import { useListExport } from './use-list-export'

vi.mock('@/lib/sheet-export', () => ({ downloadSheet: vi.fn() }))

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
)

describe('useListExport', () => {
  beforeEach(() => vi.clearAllMocks())

  it('refuses a file with no columns', async () => {
    const { result } = renderHook(
      () =>
        useListExport<string>({
          endpoint: '/unused',
          filename: 'items',
          // As "Quantity by location" does when nothing is stocked anywhere.
          toSheet: (rows, picked) => {
            const columns = picked.filter((id) => id !== 'locations')
            return {
              name: 'Items',
              columns: columns.map((header) => ({ header, kind: 'text' })),
              rows: rows.map((row) => columns.map(() => row)),
            }
          },
          fetchRows: () => Promise.resolve(['Ghutra']),
        }),
      { wrapper },
    )
    const run = (columns: string[]) =>
      result.current.mutateAsync({
        searchParams: new URLSearchParams(),
        format: 'csv',
        columns,
      })

    await expect(run(['locations'])).rejects.toBeInstanceOf(
      NoExportColumnsError,
    )
    expect(downloadSheet).not.toHaveBeenCalled()

    expect(await run(['locations', 'name'])).toBe(1)
    expect(downloadSheet).toHaveBeenCalledOnce()
  })
})
