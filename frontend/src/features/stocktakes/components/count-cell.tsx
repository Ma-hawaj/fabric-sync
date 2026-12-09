import * as React from 'react'
import { useState } from 'react'
import { Loader2Icon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { parseCount } from '../lib/stocktake-schema'
import { formatQuantity } from '../lib/stocktake-labels'
import type { SaveCountInput, SheetRow } from '../types/stocktake'

/** What a count cell needs to save; the sheet passes the same functions to every row. */
export interface CountActions {
  save: (input: SaveCountInput) => Promise<unknown>
  clear: (row: Pick<SheetRow, 'itemKind' | 'itemId'>) => Promise<unknown>
}

interface CountCellProps {
  row: SheetRow
  actions: CountActions
  readOnly: boolean
}

/** Moves focus to the next row's count input, so a counter can type, Enter, type. */
function focusNext(from: HTMLInputElement) {
  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-count-input]'),
  )
  const next = inputs.at(inputs.indexOf(from) + 1)
  if (!next) return
  next.focus()
  next.select()
}

/**
 * One row's count, saved on its own when the counter presses Enter or leaves
 * the field. The draft lives here, not in a sheet-wide form: a keystroke
 * re-renders this cell and nothing else, however long the sheet is.
 *
 * The sheet remounts the cell (by key) when the saved count changes, so a
 * refetch after someone's save resets the draft — but never while this cell
 * is the one being typed into, since its own key only changes once its own
 * save lands.
 */
export const CountCell = React.memo(function CountCell({
  row,
  actions,
  readOnly,
}: CountCellProps) {
  const saved = row.countedQuantity === null ? '' : String(row.countedQuantity)
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // The text last sent to the server, until the saved row comes back.
  const sent = React.useRef<string | null>(null)
  const label = `Count for ${row.name}`

  if (readOnly) {
    return (
      <span className="tabular-nums">
        {row.countedQuantity === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          formatQuantity(row.countedQuantity)
        )}
      </span>
    )
  }

  /**
   * Validates the draft and, if it is a new count, starts saving it. Returns
   * false only when the draft is invalid — the save itself runs on, so Enter
   * can move to the next row without waiting for the server.
   */
  const commit = (): boolean => {
    const text = draft.trim()
    // Already saved, or already on its way (Enter, then the blur that
    // moving focus causes).
    if (text === (sent.current ?? saved)) {
      setError(null)
      return true
    }
    // Emptying a counted cell is not a count of zero: put it back.
    if (text === '' && row.countedQuantity !== null) {
      setDraft(saved)
      setError(null)
      return true
    }
    const parsed = parseCount(text)
    if (!parsed.ok) {
      setError(parsed.error)
      return false
    }
    sent.current = text
    setPending(true)
    setError(null)
    actions
      .save({
        itemKind: row.itemKind,
        itemId: row.itemId,
        countedQuantity: parsed.value,
      })
      .catch((e: unknown) => {
        sent.current = null
        setError(
          e instanceof ApiError ? e.message : 'Could not save this count.',
        )
      })
      .finally(() => setPending(false))
    return true
  }

  const clear = async () => {
    setPending(true)
    setError(null)
    try {
      await actions.clear(row)
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : 'Could not clear this count.',
      )
      setPending(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex items-center gap-1">
        <Input
          data-count-input=""
          aria-label={label}
          aria-invalid={error !== null}
          inputMode="decimal"
          autoComplete="off"
          placeholder="—"
          className={cn(
            'h-7 w-24 text-end tabular-nums',
            row.countedQuantity !== null && 'font-medium',
          )}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            if (error) setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              if (commit()) focusNext(e.currentTarget)
            } else if (e.key === 'Escape') {
              setDraft(saved)
              setError(null)
            }
          }}
          onBlur={() => commit()}
        />
        {pending ? (
          <Loader2Icon
            aria-label="Saving"
            className="h-4 w-4 animate-spin text-muted-foreground"
          />
        ) : (
          row.countedQuantity !== null && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Clear count for ${row.name}`}
              title="Clear count"
              onClick={() => void clear()}
            >
              <XIcon className="h-3.5 w-3.5" />
            </Button>
          )
        )}
      </div>
      {error && (
        <span
          role="alert"
          className="max-w-40 whitespace-normal text-xs text-destructive"
        >
          {error}
        </span>
      )}
    </div>
  )
})
