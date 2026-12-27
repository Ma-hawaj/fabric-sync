import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import { NotificationDialog } from './notification-dialog'
import type { NotificationDraft, NotificationKind } from './types'

vi.mock('@/lib/api', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

function fixture(): NotificationDraft {
  return {
    id: 'draft-1',
    invoiceId: 'invoice-1',
    kind: 'manual_resend',
    state: 'draft',
    previewVersion: 'version-1',
    artifactId: 'pdf-1',
    canSend: true,
    snapshot: {
      invoiceNumber: 42,
      body: 'Your invoice INV-42 is attached. Balance due: 40.000 BHD.\nفاتورتكم INV-42 مرفقة. المبلغ المتبقي: 40.000 BHD.',
      language: 'en_US',
      exclusions: [],
    },
    recipients: [
      {
        id: 'recipient-1',
        normalizedMobile: '+97333112233',
        customers: [
          { id: 'a', name: 'Ahmed', mobileNo: '33112233', enabled: true },
          { id: 'b', name: 'Ali', mobileNo: '+973 3311 2233', enabled: true },
        ],
        selected: true,
        status: 'draft',
        errorMessage: null,
      },
      {
        id: 'recipient-2',
        normalizedMobile: '+97333991122',
        customers: [
          { id: 'c', name: 'Fatima', mobileNo: '33991122', enabled: true },
        ],
        selected: true,
        status: 'draft',
        errorMessage: null,
      },
    ],
  }
}
function mount(
  kind: NotificationKind = 'manual_resend',
  onClose = vi.fn(),
  repairId?: string,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <NotificationDialog
        invoiceId="invoice-1"
        kind={kind}
        onClose={onClose}
        repairId={repairId}
      />
    </QueryClientProvider>,
  )
  return { onClose, ...view }
}

describe('notification preview and approval', () => {
  let draft: NotificationDraft
  beforeEach(() => {
    vi.clearAllMocks()
    draft = fixture()
    vi.mocked(apiClient.delete).mockResolvedValue({ data: undefined })
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: vi.fn(() => 'blob:approved-pdf'),
        revokeObjectURL: vi.fn(),
      }),
    )
    vi.mocked(apiClient.get).mockResolvedValue({
      data: new Blob(['%PDF-approved'], { type: 'application/pdf' }),
    })
    vi.mocked(apiClient.post).mockImplementation(async (path, body) => {
      if (String(path).endsWith('/selection')) {
        const input = body as { selectedMobiles: string[] }
        draft = {
          ...draft,
          previewVersion: 'version-2',
          recipients: draft.recipients.map((r) => ({
            ...r,
            selected: input.selectedMobiles.includes(r.normalizedMobile),
          })),
        }
      }
      if (String(path).endsWith('/recipients')) {
        const input = body as { mobile: string }
        draft = {
          ...draft,
          previewVersion: 'version-added',
          recipients: [
            ...draft.recipients,
            {
              id: 'recipient-other',
              normalizedMobile: input.mobile,
              customers: [],
              selected: true,
              status: 'draft',
              errorMessage: null,
            },
          ],
        }
      }
      if (String(path).endsWith('/send'))
        draft = { ...draft, state: 'approved' }
      return { data: draft }
    })
  })
  it('prepares a repair pickup notice with a ready card and no automatic send', async () => {
    draft.kind = 'invoice_ready'
    draft.artifactId = 'card-1'
    draft.snapshot.repairId = 'repair-1'
    vi.mocked(apiClient.get).mockResolvedValue({
      data: new Blob(['jpeg'], { type: 'image/jpeg' }),
    })
    mount('invoice_ready', vi.fn(), 'repair-1')
    await screen.findByAltText('Order ready card')
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/invoices/invoice-1/notifications',
        expect.objectContaining({
          kind: 'invoice_ready',
          repairId: 'repair-1',
        }),
      ),
    )
    expect(apiClient.get).toHaveBeenCalledWith('/documents/card-1/content', {
      responseType: 'blob',
    })
    expect(
      screen.getByRole('link', { name: 'Open or download the ready card' }),
    ).toHaveProperty('download', 'ready-card.jpg')
    expect(
      vi
        .mocked(apiClient.post)
        .mock.calls.some(([path]) => String(path).endsWith('/send')),
    ).toBe(false)
  })

  it('shows every customer grouped by unique mobile and only sends after explicit approval', async () => {
    mount()
    await screen.findByTitle('Invoice PDF preview')
    expect(screen.getByText(/2 unique mobiles selected/)).toBeTruthy()
    expect(screen.getByText(/Ahmed, Ali/)).toBeTruthy()
    expect(screen.getByText(/فاتورتكم INV-42/).textContent).toBe(
      draft.snapshot.body,
    )
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes).toHaveLength(2)
    expect(
      checkboxes.every((box) => box.getAttribute('aria-checked') === 'true'),
    ).toBe(true)
    expect(
      vi
        .mocked(apiClient.post)
        .mock.calls.some(([path]) => String(path).endsWith('/send')),
    ).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/notifications/draft-1/send',
        {
          previewVersion: 'version-1',
          selectedMobiles: ['+97333112233', '+97333991122'],
        },
      ),
    )
    expect(apiClient.get).toHaveBeenCalledWith('/documents/pdf-1/content', {
      responseType: 'blob',
    })
  })
  it('persists a reviewed selection with a new version and permits deselecting every destination', async () => {
    mount()
    await screen.findByTitle('Invoice PDF preview')
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    await screen.findByText(/1 unique mobile selected/)
    expect(apiClient.post).toHaveBeenCalledWith(
      '/notifications/draft-1/selection',
      { previewVersion: 'version-1', selectedMobiles: ['+97333991122'] },
    )
    fireEvent.click(screen.getAllByRole('checkbox')[1])
    await screen.findByText(/0 unique mobiles selected/)
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Send via WhatsApp',
      }).disabled,
    ).toBe(true)
  })
  it('adds another number to the recipients and blocks sending until it is added', async () => {
    mount()
    await screen.findByTitle('Invoice PDF preview')
    const sendButton = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Send via WhatsApp',
      })
    const input = screen.getByLabelText<HTMLInputElement>(
      'Send to another number',
    )
    fireEvent.change(input, { target: { value: '334' } })
    await waitFor(() => expect(sendButton().disabled).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }))
    await screen.findByText(/enter a valid phone number/i)

    fireEvent.change(input, { target: { value: '33445566' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }))
    await screen.findByText(/Other number/)
    expect(apiClient.post).toHaveBeenCalledWith(
      '/notifications/draft-1/recipients',
      { previewVersion: 'version-1', mobile: '+97333445566' },
    )
    expect(screen.getByText(/3 unique mobiles selected/)).toBeTruthy()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    expect(input.value).toBe('')
    fireEvent.click(sendButton())
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/notifications/draft-1/send',
        {
          previewVersion: 'version-added',
          selectedMobiles: ['+97333112233', '+97333991122', '+97333445566'],
        },
      ),
    )
  })
  it('keeps a refused number in the field and explains why', async () => {
    mount()
    await screen.findByTitle('Invoice PDF preview')
    vi.mocked(apiClient.post).mockRejectedValueOnce(
      new Error('WhatsApp invoice updates are disabled for this mobile.'),
    )
    const input = screen.getByLabelText<HTMLInputElement>(
      'Send to another number',
    )
    fireEvent.change(input, { target: { value: '33445566' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }))
    await screen.findByText(/updates are disabled for this mobile/)
    expect(input.value).not.toBe('')
    expect(screen.queryByText(/Other number/)).toBeNull()
  })
  it('prompts for the updated invoice after an edit and skipping makes no send request', async () => {
    const { onClose } = mount('invoice_updated')
    await screen.findByRole('heading', {
      name: 'Invoice saved. Send the updated invoice?',
    })
    await screen.findByTitle('Invoice PDF preview')
    expect(apiClient.post).toHaveBeenCalledWith(
      '/invoices/invoice-1/notifications',
      expect.objectContaining({ kind: 'invoice_updated' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onClose).toHaveBeenCalled()
    await waitFor(() =>
      expect(apiClient.delete).toHaveBeenCalledWith('/notifications/draft-1'),
    )
    expect(
      vi
        .mocked(apiClient.post)
        .mock.calls.some(([path]) => String(path).endsWith('/send')),
    ).toBe(false)
  })
  it('discards an unmounted preview without sending', async () => {
    const { unmount } = mount()
    await screen.findByTitle('Invoice PDF preview')
    unmount()
    await waitFor(() =>
      expect(apiClient.delete).toHaveBeenCalledWith('/notifications/draft-1'),
    )
    expect(apiClient.post).not.toHaveBeenCalledWith(
      '/notifications/draft-1/send',
      expect.anything(),
    )
  })
  it('discards a preview that finishes preparing after the dialog closes', async () => {
    let resolve: (value: { data: NotificationDraft }) => void = () => {}
    vi.mocked(apiClient.post).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const { unmount } = mount()
    await waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    unmount()
    resolve({ data: draft })
    await waitFor(() =>
      expect(apiClient.delete).toHaveBeenCalledWith('/notifications/draft-1'),
    )
  })
  it('keeps sending disabled until the actual attachment is available', async () => {
    vi.mocked(apiClient.get).mockImplementation(() => new Promise(() => {}))
    mount()
    await screen.findByText(/2 unique mobiles selected/)
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Send via WhatsApp',
      }).disabled,
    ).toBe(true)
    expect(screen.queryByTitle('Invoice PDF preview')).toBeNull()
  })
  it('blocks a stale preview after the server detects changes', async () => {
    vi.mocked(apiClient.post).mockImplementation(async (path) => {
      if (String(path).endsWith('/send'))
        throw Object.assign(
          new Error('The invoice changed. Refresh before sending.'),
          { status: 409 },
        )
      return { data: draft }
    })
    mount()
    await screen.findByTitle('Invoice PDF preview')
    fireEvent.click(screen.getByRole('button', { name: 'Send via WhatsApp' }))
    await screen.findByText(
      'This preview is out of date. Refresh before sending.',
    )
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Send via WhatsApp',
      }).disabled,
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBeTruthy()
  })
  it('passes repair identity through preparation and refresh', async () => {
    draft.artifactId = null
    draft.snapshot.repairId = 'repair-1'
    mount('invoice_ready', vi.fn(), 'repair-1')
    await screen.findByRole('heading', {
      name: 'Repair ready for pickup — notify customer',
    })
    expect(apiClient.post).toHaveBeenCalledWith(
      '/invoices/invoice-1/notifications',
      expect.objectContaining({ kind: 'invoice_ready', repairId: 'repair-1' }),
    )
    expect(
      screen
        .getByRole('button', { name: 'Send via WhatsApp' })
        .hasAttribute('disabled'),
    ).toBe(false)
  })

  it.each([undefined, 'other-repair'])(
    'refreshes a mismatched repair preview (%s) with the selected repair identity',
    async (returnedRepairId) => {
      draft.artifactId = null
      draft.snapshot.repairId = returnedRepairId
      mount('invoice_ready', vi.fn(), 'repair-1')
      await screen.findByText(
        'This preview does not match the selected repair. Refresh it before sending.',
      )
      expect(
        screen
          .getByRole('button', { name: 'Send via WhatsApp' })
          .hasAttribute('disabled'),
      ).toBe(true)
      const initialRequest = vi.mocked(apiClient.post).mock.calls[0][1]
      draft = {
        ...draft,
        id: 'repair-draft',
        snapshot: { ...draft.snapshot, repairId: 'repair-1' },
      }
      fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
      await waitFor(() => {
        expect(apiClient.post).toHaveBeenNthCalledWith(
          2,
          '/invoices/invoice-1/notifications',
          initialRequest,
        )
        expect(
          screen.getByRole<HTMLButtonElement>('button', {
            name: 'Send via WhatsApp',
          }).disabled,
        ).toBe(false)
      })
      expect(initialRequest).toEqual(
        expect.objectContaining({
          kind: 'invoice_ready',
          repairId: 'repair-1',
        }),
      )
      expect(
        screen.queryByText(/does not match the selected repair/),
      ).toBeNull()
      expect(
        vi
          .mocked(apiClient.post)
          .mock.calls.some(([path]) => String(path).endsWith('/send')),
      ).toBe(false)
    },
  )
})
