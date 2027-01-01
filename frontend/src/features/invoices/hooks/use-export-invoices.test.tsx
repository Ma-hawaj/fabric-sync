import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type * as ApiModule from '@/lib/api'
import { apiClient } from '@/lib/api'
import { captureDownloads } from '@/lib/download-fixtures'
import { listResponse } from '@/lib/list-fixtures'
import { useExportInvoices } from './use-export-invoices'

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn() },
}))

const ROWS = [{ invoiceNumber: 1, createdBy: 'u1' }]

async function exportCsv(
  columns: string[],
  users: () => Promise<{ data: unknown }>,
) {
  vi.mocked(apiClient.get)
    .mockReset()
    .mockImplementation((url: string) =>
      url === '/users'
        ? users()
        : Promise.resolve({ data: listResponse(ROWS) }),
    )
  const { blobs, filenames } = captureDownloads()
  const client = new QueryClient()
  const { result } = renderHook(() => useExportInvoices(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  await result.current.mutateAsync({
    searchParams: new URLSearchParams('page=3&perPage=10&sort=x&filters=y'),
    format: 'csv',
    columns,
  })
  return {
    csv: await blobs[0].text(),
    filename: filenames[0],
    urls: vi.mocked(apiClient.get).mock.calls.map(([url]) => url),
  }
}

const directory = () =>
  Promise.resolve({ data: [{ id: 'u1', name: 'Sara', email: null }] })

describe('useExportInvoices', () => {
  it("asks for every row of the table's filters and sort", async () => {
    const { csv, filename, urls } = await exportCsv(
      ['invoiceNumber'],
      directory,
    )
    // No staff lookup when Created by isn't picked.
    expect(urls).toEqual(['/invoices?sort=x&filters=y'])
    expect(csv).toContain('Invoice\r\nINV-1')
    expect(filename).toMatch(/^invoices-\d{4}-\d{2}-\d{2}\.csv$/)
  })

  it('names the staff member who created each invoice', async () => {
    const { csv } = await exportCsv(['createdBy'], directory)
    expect(csv).toContain('Created by\r\nSara')
  })

  it('still exports when the staff directory is down', async () => {
    const { csv } = await exportCsv(['createdBy'], () =>
      Promise.reject(new Error('down')),
    )
    expect(csv).toContain('Staff directory unavailable')
  })
})
