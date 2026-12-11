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

/** One count sent from this cell: the text as typed, and what was saved. */
interface Submission {
  text: string
  input: SaveCountInput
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
 * - Leaving an untouched cell saves nothing; Enter always saves, so a recount
 *   that finds the same quantity still restamps when it was counted.
 * - Saves for one cell go out one at a time: a count typed while the last is
 *   in flight waits for it, so the server can't apply them out of order.
 * - A refetch that brings someone else's count replaces the draft only when
 *   it holds no unsaved edit; otherwise the edit stays and the other count is
 *   shown beside it.
 */
export const CountCell = React.memo(function CountCell({
  row,
  actions,
  readOnly,
}: CountCellProps) {
  const saved = row.countedQuantity === null ? '' : String(row.countedQuantity)
  const [draft, setDraft] = useState(saved)
  // The saved count the draft was last in step with.
  const [base, setBase] = useState(saved)
  // The latest count sent to the server, until a refetch brings it back.
  // Matched by value, so "12.50" sent is acknowledged by 12.5 saved.
  const [sent, setSent] = useState<Submission | null>(null)
  // Someone else's count that arrived while this cell held an unsaved edit.
  const [conflict, setConflict] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const inFlight = React.useRef(false)
  const queued = React.useRef<Submission | null>(null)
  const label = `Count for ${row.name}`

  // A new saved count from the server: follow it unless the draft holds an
  // edit that isn't it (adjusting state while rendering, not in an effect).
  if (saved !== base) {
    setBase(saved)
    const text = draft.trim()
    if (sent !== null && row.countedQuantity === sent.input.countedQuantity) {
      // Our latest count came back.
      setDraft(saved)
      setSent(null)
      setConflict(null)
    } else if (sent !== null) {
      // An earlier result while a newer count is still on its way: keep the
      // newer one on screen; its own refetch follows.
    } else if (text === base || text === saved) {
      setDraft(saved)
      setConflict(null)
    } else {
      setConflict(saved)
    }
  }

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

  const send = (submission: Submission) => {
    if (inFlight.current) {
      queued.current = submission
      return
    }
    inFlight.current = true
    setPending(true)
    actions
      .save(submission.input)
      // A later save that succeeds replaces an earlier one's error.
      .then(() => setError(null))
      .catch((e: unknown) => {
        // Forget only this submission: a newer one queued behind it still
        // counts as sent.
        setSent((current) => (current === submission ? null : current))
        setError(
          e instanceof ApiError ? e.message : 'Could not save this count.',
        )
      })
      .finally(() => {
        inFlight.current = false
        const next = queued.current
        queued.current = null
        if (next) send(next)
        else setPending(false)
      })
  }

  /**
   * Validates the draft and starts saving it. `explicit` (Enter) saves even an
   * unchanged count; leaving the field saves only a change. Returns false
   * only when the draft is invalid — the save runs on, so Enter can move to
   * the next row without waiting for the server.
   */
  const commit = (explicit: boolean): boolean => {
    const text = draft.trim()
    // Untouched, or already on its way (Enter, then the blur that moving
    // focus causes).
    if (text === sent?.text || (!explicit && text === base)) {
      setError(null)
      return true
    }
    // Emptying a counted cell is not a count of zero: put it back.
    if (text === '' && row.countedQuantity !== null) {
      setDraft(base)
      setConflict(null)
      setError(null)
      return true
    }
    const parsed = parseCount(text)
    if (!parsed.ok) {
      setError(parsed.error)
      return false
    }
    const submission: Submission = {
      text,
      input: {
        itemKind: row.itemKind,
        itemId: row.itemId,
        countedQuantity: parsed.value,
      },
    }
    setSent(submission)
    setConflict(null)
    setError(null)
    send(submission)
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
    } finally {
      // The cell stays mounted across the refetch, so this must reset itself.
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
              if (commit(true)) focusNext(e.currentTarget)
            } else if (e.key === 'Escape') {
              setDraft(base)
              setConflict(null)
              setError(null)
            }
          }}
          onBlur={() => commit(false)}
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
      {conflict !== null && (
        <span
          role="status"
          className="max-w-40 whitespace-normal text-xs text-muted-foreground"
        >
          {row.countedByName ?? 'Someone'} saved{' '}
          {conflict === '' ? 'no count' : conflict} meanwhile. Enter keeps
          yours, Esc takes theirs.
        </span>
      )}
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
