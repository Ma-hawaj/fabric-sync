import * as React from 'react'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useDataTable } from '@/hooks/use-data-table'
import { useListParams } from '@/hooks/use-list-params'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/data-table/data-table'
import { DataTableAdvancedToolbar } from '@/components/data-table/data-table-advanced-toolbar'
import { getGiftCardColumns } from './components/gift-card-columns'
import { useGiftCards } from './hooks/use-gift-cards'
import { useUpdateGiftCard } from './hooks/use-update-gift-card'
import { useDownloadGiftCardImage } from './hooks/use-download-gift-card-image'
import { GiftCardRecipientDialog } from './components/gift-card-recipient-dialog'
import { SendGiftCardDialog } from './components/send-gift-card-dialog'
import { ReplaceGiftCardDialog } from './components/replace-gift-card-dialog'
import type { GiftCard } from './types/gift-card'

export function GiftCardsPage() {
  const [editing, setEditing] = useState<GiftCard | null>(null)
  const [sending, setSending] = useState<GiftCard | null>(null)
  const [replacing, setReplacing] = useState<GiftCard | null>(null)
  const updateGiftCard = useUpdateGiftCard()
  const download = useDownloadGiftCardImage()
  const today = React.useMemo(() => new Date().toISOString().slice(0, 10), [])

  const toggleActive = React.useCallback(
    (card: GiftCard) => {
      const pending = updateGiftCard.mutateAsync({
        id: card.id,
        isActive: !card.isActive,
      })
      toast.promise(pending, {
        loading: card.isActive
          ? `Voiding ${card.code}...`
          : `Restoring ${card.code}...`,
        success: (updated) =>
          updated.isActive
            ? `${updated.code} can be spent again.`
            : `${updated.code} was voided and can no longer be spent.`,
        error: 'Could not update this gift card. Please try again.',
      })
    },
    [updateGiftCard],
  )

  const columns = React.useMemo(
    () =>
      getGiftCardColumns(
        toggleActive,
        updateGiftCard.isPending,
        today,
        setEditing,
        setSending,
        (card) => {
          toast.promise(download.mutateAsync(card.id), {
            loading: 'Preparing gift card image…',
            success: 'Gift card image downloaded.',
            error: 'Could not download the gift card image. Please try again.',
          })
        },
        download.isPending,
        setReplacing,
      ),
    [toggleActive, updateGiftCard.isPending, today, download],
  )

  const { searchParams } = useListParams({ columns })
  const {
    data: giftCards,
    pageCount,
    total,
    isLoading,
    isFetching,
  } = useGiftCards(searchParams)

  const { table } = useDataTable({
    data: giftCards,
    columns,
    getRowId: (row) => row.id,
    pageCount,
    rowCount: total,
    enableAdvancedFilter: true,
    initialState: { columnPinning: { right: ['actions'] } },
  })

  return (
    <div
      data-slot="list-page"
      className="flex h-full min-h-0 min-w-0 flex-col gap-5 [&>:first-child]:shrink-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Gift Cards{' '}
            <span className="ms-2 align-middle text-xs font-normal text-muted-foreground tabular-nums">
              {isLoading ? '…' : total.toLocaleString()} records
            </span>
          </h1>
          <p className="mt-1.5 hidden text-sm leading-relaxed text-muted-foreground sm:block">
            Balances, expiry dates and card status.
          </p>
        </div>
        <Button nativeButton={false} render={<Link to="/gift-cards/new" />}>
          <PlusIcon className="h-4 w-4" />
          Issue Free Gift Card
        </Button>
      </div>

      <DataTable isLoading={isLoading} isFetching={isFetching} table={table}>
        <DataTableAdvancedToolbar
          table={table}
          defaultSearchColumnId="code"
          quickFilter={{ columnId: 'status', allLabel: 'All statuses' }}
        />
      </DataTable>
      {editing && (
        <GiftCardRecipientDialog
          key={editing.id}
          card={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {sending && (
        <SendGiftCardDialog
          key={sending.id}
          card={sending}
          onClose={() => setSending(null)}
        />
      )}
      {replacing && (
        <ReplaceGiftCardDialog
          card={replacing}
          onClose={() => setReplacing(null)}
        />
      )}
    </div>
  )
}
