import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { apiClient } from '@/lib/api'
import { BranchDayNotice } from './branch-day-notice'

function renderNotice(status: object) {
  const get = vi.spyOn(apiClient, 'get').mockResolvedValue({
    data: {
      branchName: 'Main Branch',
      requireOpening: false,
      openingRecorded: false,
      closed: false,
      ...status,
    },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BranchDayNotice branchId="branch-1" />
    </QueryClientProvider>,
  )
  return get
}

afterEach(() => vi.restoreAllMocks())

describe('BranchDayNotice', () => {
  it('says the branch is closed', async () => {
    renderNotice({ closed: true })
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Main Branch is closed for today/,
    )
  })

  it('asks for opening cash where it is required', async () => {
    renderNotice({ requireOpening: true })
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /opening cash for Main Branch/,
    )
  })

  it('stays quiet when opening cash is optional', async () => {
    const get = renderNotice({})
    await waitFor(() => expect(get).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
