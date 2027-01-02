import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { closureFixture, reportFixture } from '../test-fixtures'
import { branchDayMessage } from './branch-day'
import { branchDayCsv, branchDayHtml } from './export-branch-day'

const staff = (id: string | null) => (id === 'staff-1' ? 'Sara <A>' : 'Nobody')

describe('branch day export', () => {
  it('writes amounts as numbers and typed text as text', () => {
    const csv = branchDayCsv(reportFixture(), staff)
    expect(csv).toContain('Branch,Main Branch')
    expect(csv).toContain("'=Delivery,Cash,Driver")
    expect(csv).toContain('Cash,50,7,5,52,2.5')
  })

  it('names repairs in their own series, at the branch’s local time', () => {
    expect(branchDayCsv(reportFixture(), staff)).toContain(
      '00:30,Repair payment,REP-12,Cash,7',
    )
  })

  it('shows the saved count, who closed it and what changed later', () => {
    const [payment] = reportFixture().activity
    const report = reportFixture({
      closure: closureFixture(),
      laterChanges: [{ before: payment, after: { ...payment, amount: 6.5 } }],
      revisedComparison: { ...closureFixture().comparison, matched: true },
    })
    const csv = branchDayCsv(report, staff)
    expect(csv).toContain('Cash,69.5,69,0.500 short')
    expect(csv).toContain('BHD 7.000 Cash is now BHD 6.500 Cash')
    expect(csv).toContain('Closing notes,Half a dinar short')
    const html = branchDayHtml(report, staff)
    expect(html).toContain('by Sara &lt;A&gt;')
    expect(html).not.toContain('Sara <A>')
  })

  it('lists a later change that leaves the count as it was', () => {
    const [payment] = reportFixture().activity
    const sale = { ...payment, kind: 'sale' as const, method: null }
    const report = reportFixture({
      closure: closureFixture(),
      laterChanges: [{ before: sale, after: { ...sale, amount: 9 } }],
    })
    const csv = branchDayCsv(report, staff)
    expect(csv).toContain('BHD 7.000 is now BHD 9.000')
    expect(csv).not.toContain('against the changed records')
  })

  it('keeps an earlier closing that was reopened', () => {
    const report = reportFixture({
      reopened: [closureFixture({ reopenReason: 'Closed too early' })],
    })
    expect(branchDayCsv(report, staff)).toContain('Closed too early')
  })
})

it('passes on only the refusals about a closed or unopened branch', () => {
  const closed =
    'Main is closed for today. A manager can reopen the day on the Branch Closing page.'
  expect(branchDayMessage(new ApiError(closed, 409))).toBe(closed)
  expect(branchDayMessage(new ApiError('Already recorded.', 409))).toBeNull()
})
