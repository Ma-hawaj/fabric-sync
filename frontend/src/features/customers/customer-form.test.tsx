import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type * as ApiModule from '@/lib/api'
import { CustomerFormPage } from './customer-form'
import type { Customer } from './types/customers'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))

const preferenceLabel = 'Receive invoice and pickup updates via WhatsApp'
const customer: Customer = {
  id: 'customer-1',
  customerNumber: 23,
  name: 'Ahmed',
  mobileNo: '+97333112233',
  whatsappNotificationsEnabled: true,
  measurements: [],
  invoices: [],
}

function mount(existing?: Customer) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (existing) client.setQueryData(['customers', existing.id], existing)
  render(
    <QueryClientProvider client={client}>
      <CustomerFormPage customerId={existing?.id} />
    </QueryClientProvider>,
  )
}

describe('saving the customer WhatsApp preference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.get).mockResolvedValue({ data: customer })
    vi.mocked(apiClient.patch).mockResolvedValue({
      data: { ...customer, whatsappNotificationsEnabled: false },
    })
    vi.mocked(apiClient.post).mockResolvedValue({ data: customer })
  })

  it('keeps changes local until Save submits customer details and the preference together', async () => {
    mount(customer)
    const checkbox = screen.getByRole('checkbox', { name: preferenceLabel })
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(checkbox)
    fireEvent.change(screen.getByRole('textbox', { name: 'Full Name' }), {
      target: { value: 'Ahmed Hassan' },
    })
    const address = screen.getByRole('textbox', { name: 'Address (optional)' })
    expect(address.tagName).toBe('TEXTAREA')
    fireEvent.change(address, {
      target: { value: 'Building 1\nRoad 2, Manama' },
    })
    expect(apiClient.patch).not.toHaveBeenCalled()
    expect(apiClient.post).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith('/customers/customer-1', {
        name: 'Ahmed Hassan',
        mobileNo: '+97333112233',
        whatsappNotificationsEnabled: false,
        address: 'Building 1\nRoad 2, Manama',
      }),
    )
    expect(apiClient.patch).toHaveBeenCalledTimes(1)
    // A save lands on the customer's own page.
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/customers/$customerId',
        params: { customerId: 'customer-1' },
      }),
    )
  })

  it('loads a saved opt-out and cancels a changed preference without persisting it', () => {
    mount({ ...customer, whatsappNotificationsEnabled: false })
    const checkbox = screen.getByRole('checkbox', { name: preferenceLabel })
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(apiClient.patch).not.toHaveBeenCalled()
    expect(apiClient.post).not.toHaveBeenCalled()
    // Cancelling an edit returns to the customer it was opened from.
    expect(navigate).toHaveBeenCalledWith({
      to: '/customers/$customerId',
      params: { customerId: 'customer-1' },
    })
  })

  it('retains an unsaved preference after a failed save so it can be retried', async () => {
    vi.mocked(apiClient.patch).mockRejectedValueOnce(new Error('Save failed'))
    mount(customer)
    fireEvent.click(screen.getByRole('checkbox', { name: preferenceLabel }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
          .disabled,
      ).toBe(false),
    )
    expect(navigate).not.toHaveBeenCalled()
    expect(
      screen
        .getByRole('checkbox', { name: preferenceLabel })
        .getAttribute('aria-checked'),
    ).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(2))
    expect(apiClient.patch).toHaveBeenLastCalledWith('/customers/customer-1', {
      name: 'Ahmed',
      mobileNo: '+97333112233',
      whatsappNotificationsEnabled: false,
      address: '',
    })
    await waitFor(() => expect(navigate).toHaveBeenCalled())
  })

  it('sends a chosen customer number for a new customer', async () => {
    mount()
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Customer Number (optional)' }),
      { target: { value: 'C-6216' } },
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Full Name' }), {
      target: { value: 'Ahmed' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Phone' }), {
      target: { value: '+97333112233' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/customers',
        expect.objectContaining({ customerNumber: 6216, name: 'Ahmed' }),
      ),
    )
  })

  it('does not offer the customer number when editing', () => {
    mount(customer)
    expect(
      screen.queryByRole('textbox', { name: 'Customer Number (optional)' }),
    ).toBeNull()
  })

  it('defaults new customers to enabled and includes an explicit opt-out in the create request', async () => {
    mount()
    const checkbox = screen.getByRole('checkbox', { name: preferenceLabel })
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    fireEvent.change(screen.getByRole('textbox', { name: 'Full Name' }), {
      target: { value: 'Ahmed' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Phone' }), {
      target: { value: '+97333112233' },
    })
    fireEvent.click(checkbox)
    expect(apiClient.post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith('/customers', {
        customerNumber: null,
        name: 'Ahmed',
        mobileNo: '+97333112233',
        whatsappNotificationsEnabled: false,
        address: '',
        measurement: null,
      }),
    )
    expect(apiClient.post).toHaveBeenCalledTimes(1)
    expect(apiClient.patch).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/customers/$customerId',
        params: { customerId: 'customer-1' },
      }),
    )
  })

  it('cancels a new customer back to the customer list', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(navigate).toHaveBeenCalledWith({ to: '/customers' })
  })
})
