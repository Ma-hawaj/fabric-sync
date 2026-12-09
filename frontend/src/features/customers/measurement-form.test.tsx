import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError, apiClient } from '@/lib/api'
import type * as ApiModule from '@/lib/api'
import { MeasurementFormPage } from './measurement-form'
import type { Customer } from './types/customers'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn() },
}))

const CUSTOMER: Customer = {
  id: 'cust-1',
  customerNumber: 23,
  name: 'Ahmed',
  mobileNo: '+97333112233',
  invoices: [],
  measurements: [
    {
      id: 'meas-2',
      customerId: 'cust-1',
      readableId: 'C-23-002',
      date: new Date('2026-11-20'),
      type: 'thobe',
      fit: 'loose',
      chest: 46,
    },
    {
      id: 'meas-1',
      customerId: 'cust-1',
      readableId: 'C-23-001',
      date: new Date('2026-01-10'),
      type: 'body',
      fit: 'medium',
      chest: 44,
    },
  ],
}

function mount(customer: Customer, fromId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['customers', customer.id], customer)
  render(
    <QueryClientProvider client={client}>
      <MeasurementFormPage customerId={customer.id} fromId={fromId} />
    </QueryClientProvider>,
  )
}

// Inputs are keyed by their form path, which is also what the diagram uses to
// focus a field.
const chestInput = () =>
  document.getElementById('measurement.chest') as HTMLInputElement

describe('MeasurementFormPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.post).mockResolvedValue({ data: CUSTOMER })
  })

  it('starts from the current visit by default', () => {
    mount(CUSTOMER)

    expect(
      screen.getByRole('heading', { name: 'Update Measurements' }),
    ).toBeTruthy()
    expect(chestInput().value).toBe('46')
  })

  it('starts from the visit the customer page was showing', () => {
    mount(CUSTOMER, 'meas-1')

    expect(chestInput().value).toBe('44')
  })

  it('saves the edited values as a new visit and returns to the customer', async () => {
    mount(CUSTOMER)

    fireEvent.change(chestInput(), { target: { value: '47.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save measurements' }))

    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1))
    const [url, body] = vi.mocked(apiClient.post).mock.calls[0]
    expect(url).toBe('/customers/cust-1/measurements')
    expect(body).toMatchObject({ type: 'thobe', fit: 'loose', chest: 47.5 })
    // Always dated today, whichever visit it started from.
    expect((body as { date: string }).date).toBe(
      new Date().toISOString().slice(0, 10),
    )
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/customers/$customerId',
        params: { customerId: 'cust-1' },
      }),
    )
  })

  it('stays on the page when the server refuses the save', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(
      new ApiError('these measurements match the latest record', 400),
    )
    mount(CUSTOMER)

    fireEvent.click(screen.getByRole('button', { name: 'Save measurements' }))

    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', {
          name: 'Save measurements',
        }).disabled,
      ).toBe(false),
    )
    expect(navigate).not.toHaveBeenCalled()
  })

  it('starts a first visit blank for a customer with no measurements', () => {
    mount({ ...CUSTOMER, measurements: [] })

    expect(
      screen.getByRole('heading', { name: 'Add Measurements' }),
    ).toBeTruthy()
    expect(chestInput().value).toBe('')
  })
})
