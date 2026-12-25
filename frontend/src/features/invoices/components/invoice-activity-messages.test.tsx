import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { InvoiceActivity } from './invoice-activity'
import type { NotificationHistoryRow } from '@/features/notifications/types'

vi.mock('@/lib/api', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

function row(
  id: string,
  values: Partial<NotificationHistoryRow> = {},
): NotificationHistoryRow {
  return {
    id,
    kind: 'manual_resend',
    state: 'approved',
    createdAt: '2026-10-21T10:00:00Z',
    sendCount: 1,
    recipientCount: 1,
    queuedCount: 0,
    acceptedCount: 0,
    deliveredCount: 0,
    failedCount: 0,
    uncertainCount: 0,
    cancelledCount: 0,
    ...values,
  }
}

function mount(rows: NotificationHistoryRow[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['notifications', 'invoice-1'], rows)
  client.setQueryData(['invoices', 'invoice-1', 'history'], [])
  return render(
    <QueryClientProvider client={client}>
      <InvoiceActivity invoiceId="invoice-1" />
    </QueryClientProvider>,
  )
}

describe('WhatsApp messages in the invoice activity', () => {
  it('keeps each repair separate from the invoice pickup summary', () => {
    mount([
      row('repair-two', {
        kind: 'invoice_ready',
        repairId: 'repair-2',
        failedCount: 1,
      }),
      row('repair-one', {
        kind: 'invoice_ready',
        repairId: 'repair-1',
        queuedCount: 1,
      }),
      row('pickup', { kind: 'invoice_ready', deliveredCount: 1 }),
    ])
    const pickup = screen.getByText('Ready for pickup notice').parentElement!
    expect(within(pickup).getByText('1 delivered')).toBeTruthy()
    expect(within(pickup).queryByText('1 failed')).toBeNull()
    expect(screen.getAllByText('Repair ready notice')).toHaveLength(2)
    expect(screen.getByText('1 failed')).toBeTruthy()
    expect(screen.getByText('1 queued')).toBeTruthy()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.delete).mockResolvedValue({})
  })

  it('offers a resend on the latest messages only and loads delivery details only on demand', async () => {
    mount([
      row('latest-invoice', { deliveredCount: 1 }),
      row('latest-ready', { kind: 'invoice_ready', queuedCount: 1 }),
      row('old-invoice', { kind: 'invoice_updated', failedCount: 1 }),
    ])
    expect(screen.getByText('1 delivered')).toBeTruthy()
    expect(screen.getByText('1 queued')).toBeTruthy()
    expect(
      screen.getAllByRole('button', { name: 'Preview resend' }),
    ).toHaveLength(2)
    expect(apiClient.get).not.toHaveBeenCalled()
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: [row('old-invoice', { failedCount: 1 })],
    })
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        recipients: [
          {
            id: 'selected',
            selected: true,
            customers: [{ name: 'Ahmed' }],
            normalizedMobile: '+97333112233',
            status: 'failed',
            errorMessage: 'Provider rejected the message.',
          },
          {
            id: 'excluded',
            selected: false,
            customers: [{ name: 'Excluded customer' }],
            normalizedMobile: '+97333991122',
            status: 'draft',
          },
        ],
      },
    })
    const olderEntry = screen.getByText(
      'Updated invoice message',
    ).parentElement!
    fireEvent.click(within(olderEntry).getByText('Delivery details'))
    await screen.findByText('Send 1')
    expect(
      within(olderEntry).queryByRole('button', { name: 'Preview resend' }),
    ).toBeNull()
    fireEvent.click(within(olderEntry).getByText('Recipients'))
    await screen.findByText('Provider rejected the message.')
    expect(apiClient.get).toHaveBeenNthCalledWith(
      1,
      '/notifications/old-invoice/sends',
    )
    expect(apiClient.get).toHaveBeenNthCalledWith(
      2,
      '/notifications/old-invoice',
    )
    expect(screen.queryByText(/Excluded customer/)).toBeNull()
  })

  it('shows no messages when no send has been approved', () => {
    mount([])
    expect(screen.getByText('No activity recorded.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Preview resend' })).toBeNull()
  })

  it('opens a new preview for the latest send and keeps failed and uncertain outcomes visible', async () => {
    mount([
      row('latest-invoice', {
        recipientCount: 2,
        failedCount: 1,
        uncertainCount: 1,
      }),
      row('latest-ready', { kind: 'invoice_ready', acceptedCount: 1 }),
    ])
    expect(screen.getByText('1 failed · 1 uncertain')).toBeTruthy()
    expect(screen.getByText('1 accepted')).toBeTruthy()
    expect(screen.queryByText(/delivered/)).toBeNull()
    vi.mocked(apiClient.post).mockResolvedValue({
      data: {
        id: 'new-preview',
        invoiceId: 'invoice-1',
        kind: 'invoice_ready',
        state: 'draft',
        previewVersion: 'v1',
        canSend: true,
        artifactId: null,
        snapshot: {
          invoiceNumber: 42,
          body: 'Ready for pickup.',
          exclusions: [],
        },
        recipients: [],
      },
    })
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Preview resend' })[1],
    )
    await screen.findByText('Ready for pickup.')
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/invoices/invoice-1/notifications',
        {
          kind: 'invoice_ready',
          resendOf: 'latest-ready',
          requestId: expect.any(String),
        },
      ),
    )
    expect(apiClient.post).toHaveBeenCalledTimes(1)
  })

  it('keeps one version entry after an approved resend and expands the earlier delivery under it', async () => {
    let history = [
      row('original-ready', { kind: 'invoice_ready', deliveredCount: 1 }),
    ]
    const draft = {
      id: 'resent-ready',
      invoiceId: 'invoice-1',
      kind: 'invoice_ready',
      state: 'draft',
      previewVersion: 'v1',
      canSend: true,
      artifactId: null,
      snapshot: {
        invoiceNumber: 42,
        body: 'Ready for pickup.',
        language: 'en_US',
        exclusions: [],
      },
      recipients: [
        {
          id: 'recipient',
          normalizedMobile: '+97333112233',
          selected: true,
          customers: [
            {
              id: 'customer',
              name: 'Ahmed',
              mobileNo: '33112233',
              enabled: true,
            },
          ],
          status: 'draft',
          errorMessage: null,
        },
      ],
    }
    vi.mocked(apiClient.get).mockImplementation(async (path) => ({
      data: String(path).endsWith('/sends')
        ? [
            row('resent-ready', { kind: 'invoice_ready', queuedCount: 1 }),
            row('original-ready', { kind: 'invoice_ready', deliveredCount: 1 }),
          ]
        : history,
    }))
    vi.mocked(apiClient.post).mockImplementation(async (path) => {
      if (String(path).endsWith('/send')) {
        history = [
          row('resent-ready', {
            kind: 'invoice_ready',
            queuedCount: 1,
            sendCount: 2,
          }),
        ]
        return { data: { ...draft, state: 'approved' } }
      }
      return { data: draft }
    })
    mount(history)
    fireEvent.click(screen.getByRole('button', { name: 'Preview resend' }))
    await screen.findByText('Ready for pickup.')
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))
    await screen.findByText('1 queued')
    fireEvent.click(screen.getByText('Close', { selector: 'button' }))
    await screen.findByText(/2 sends/)
    expect(screen.getAllByText('Delivery details')).toHaveLength(1)
    fireEvent.click(screen.getByText('Delivery details'))
    await screen.findByText('Send 2')
    expect(screen.getByText('Send 1')).toBeTruthy()
    expect(screen.getByText(/1 delivered/)).toBeTruthy()
    expect(
      screen.getAllByRole('button', { name: 'Preview resend' }),
    ).toHaveLength(1)
  })

  it('keeps the latest failed message in view when older activity is folded', () => {
    const day = (n: number) => `2026-10-2${n}T10:00:00Z`
    mount([
      row('r3', { kind: 'invoice_ready', repairId: 'c', createdAt: day(5) }),
      row('r2', { kind: 'invoice_ready', repairId: 'b', createdAt: day(4) }),
      row('r1', { kind: 'invoice_ready', repairId: 'a', createdAt: day(3) }),
      row('pickup', {
        kind: 'invoice_ready',
        createdAt: day(2),
        deliveredCount: 1,
      }),
      row('invoice', { createdAt: day(1), failedCount: 1 }),
    ])
    expect(screen.getByText('1 failed')).toBeTruthy()
    expect(screen.queryByText('1 delivered')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }))
    expect(screen.getByText('1 delivered')).toBeTruthy()
  })
})
