import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { apiClient } from '@/lib/api'
import { CONTEXT } from '../test-fixtures'
import type { ReturnContext } from '../types/returns'
import { InvoiceAdjustmentDialog } from './order-resolution-actions'

const uncollected: ReturnContext = {
  ...CONTEXT,
  lines: CONTEXT.lines.map((line) => ({ ...line, collected: false })),
}
const collected: ReturnContext = {
  ...CONTEXT,
  lines: CONTEXT.lines.map((line) => ({ ...line, collected: true })),
}
const NOTICE = /Nothing on this invoice can be returned/

it('opens the form once a refresh finds something to return, and keeps it', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const key = ['invoices', 'invoice-1', 'returns']
  client.setQueryData(key, uncollected)
  vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('offline'))
  render(
    <QueryClientProvider client={client}>
      <InvoiceAdjustmentDialog
        invoiceId="invoice-1"
        action="return"
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  )
  expect(screen.getByText(NOTICE)).toBeTruthy()

  await act(async () => client.setQueryData(key, collected))
  expect(await screen.findByLabelText(/reason/i)).toBeTruthy()
  expect(screen.queryByText(NOTICE)).toBeNull()

  // Saving refreshes the context before the form closes.
  await act(async () => {
    client.setQueryData(key, uncollected)
    // The cache tells the dialog on a timer; let it re-render first.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(screen.getByLabelText(/reason/i)).toBeTruthy()
  expect(screen.queryByText(NOTICE)).toBeNull()
})
