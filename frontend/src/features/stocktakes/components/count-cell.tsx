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

/** A count that failed to save, kept by the sheet until it is resolved. */
export interface UnsavedCount {
  name: string
  text: string
}

/** What a count cell needs to save; the sheet passes the same functions to every row. */
export interface CountActions {
  /** Resolves with the saved row; its `countedAt` identifies this save. */
  save: (
    input: SaveCountInput,
  ) => Promise<Partial<Pick<SheetRow, 'countedAt'>> | undefined>
  clear: (row: Pick<SheetRow, 'itemKind' | 'itemId'>) => Promise<unknown>
  /**
   * Told when a count fails to save (with what was typed) and when that is
   * resolved (`null`) — a later save succeeds, the edit is discarded with
   * Esc, or the count is cleared — so the sheet can hold confirmation back,
   * and keep the typed value, until nothing is left unsaved.
   */
  reportUnsaved?: (key: string, unsaved: UnsavedCount | null) => void
  /** A failed count kept by the sheet, restored when the row comes back. */
  unsavedDraft?: (key: string) => string | undefined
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

const NOT_SAVED = 'This count did not save.'

/**
 * One row's count, saved on its own when the counter presses Enter or leaves
 * the field. The draft lives here, not in a sheet-wide form: a keystroke
 * re-renders this cell and nothing else, however long the sheet is.
 *
 * - Leaving an untouched cell saves nothing; Enter always saves, so a recount
 *   that finds the same quantity still restamps when it was counted.
 * - Saves for one cell go out one at a time: a count typed while the last is
 *   in flight waits for it, so the server can't apply them out of order.
 * - Each refetched count is told apart by its `countedAt`: one of this cell's
 *   own saves (the save response carries its `countedAt`), a stale result
 *   older than our latest save, or someone else's later count — which
 *   replaces the draft only when it holds no unsaved edit, and is otherwise
 *   shown beside it. A refetch landing while a save is in flight waits until
 *   that save settles.
 * - A count that fails to save is reported to the sheet with what was typed,
 *   so confirm waits for it and the draft survives the row leaving the page.
 */
export const CountCell = React.memo(function CountCell({
  row,
  actions,
  readOnly,
}: CountCellProps) {
  const key = `${row.itemKind}:${row.itemId}`
  const saved = row.countedQuantity === null ? '' : String(row.countedQuantity)
  const [restored] = useState(() => actions.unsavedDraft?.(key))
  const [draft, setDraft] = useState(restored ?? saved)
  // The server's count the draft was last in step with, and the
  // `countedAt` of the last refetched row this cell has dealt with.
  const [base, setBase] = useState(saved)
  const [seenAt, setSeenAt] = useState(row.countedAt)
  // The latest count sent and not yet answered (in flight or queued). The
  // ref mirrors it synchronously, for the blur that Enter's focus move
  // fires before React has re-rendered.
  const [sent, setSent] = useState<Submission | null>(null)
  const latest = React.useRef<Submission | null>(null)
  // The latest count the server accepted, until a refetch brings it back.
  const [settled, setSettled] = useState<{
    text: string
    at: string | null
  } | null>(null)
  // The `countedAt` of every save of ours since our latest was refetched.
  const [mine, setMine] = useState<readonly string[]>([])
  // A clear of ours, until the refetch shows no count.
  const [clearing, setClearing] = useState(false)
  // Someone else's count that arrived while this cell held an unsaved edit.
  const [conflict, setConflict] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(
    restored === undefined ? null : NOT_SAVED,
  )
  // The text whose save failed, until it is saved, discarded or cleared.
  const [failed, setFailed] = useState<string | null>(restored ?? null)
  const [pending, setPending] = useState(false)
  const inFlight = React.useRef(false)
  const queued = React.useRef<Submission | null>(null)
  const label = `Count for ${row.name}`

  // A refetched row this cell hasn't dealt with (adjusting state while
  // rendering, not in an effect). Deferred while a save of ours is in
  // flight: once it settles, the same row is looked at again.
  const at = row.countedAt
  if (at !== seenAt && sent === null) {
    const text = draft.trim()
    setSeenAt(at)
    if (at !== null && settled !== null && at === settled.at) {
      // Our accepted count came back. Normalise the draft only if it still
      // holds that count; an edit typed since stays as it is.
      setBase(saved)
      setSettled(null)
      setMine([])
      if (text === settled.text) setDraft(saved)
      setConflict(null)
    } else if (at !== null && mine.includes(at)) {
      // A late result of an earlier save of ours: the latest one's refetch
      // follows.
    } else if (
      at !== null &&
      settled?.at != null &&
      Date.parse(at) < Date.parse(settled.at)
    ) {
      // Someone else's count from before our accepted save: stale.
    } else if (at === null && clearing) {
      // Our clear came back. Keep an edit typed since.
      setClearing(false)
      setBase('')
      if (text === base) setDraft('')
      setConflict(null)
    } else {
      // Someone else's later count (or clear).
      setBase(saved)
      setSettled(null)
      setMine([])
      if (text === base || text === saved) {
        setDraft(saved)
        setConflict(null)
      } else {
        setConflict(saved)
      }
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

  const resolveFailure = () => {
    setFailed(null)
    setError(null)
    actions.reportUnsaved?.(key, null)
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
      .then((response) => {
        const savedAt = response?.countedAt ?? null
        if (savedAt !== null) setMine((values) => [...values, savedAt])
        // A later save that succeeds resolves an earlier one's failure.
        resolveFailure()
        // Only the latest submission settles: an earlier one finishing
        // while a newer one is queued leaves that one outstanding.
        if (latest.current === submission) {
          latest.current = null
          setSent(null)
          setSettled({ text: submission.text, at: savedAt })
        }
      })
      .catch((e: unknown) => {
        // Forget only this submission: a newer one queued behind it still
        // counts as sent.
        if (latest.current === submission) {
          latest.current = null
          setSent(null)
        }
        setError(e instanceof ApiError ? e.message : NOT_SAVED)
        setFailed(submission.text)
        actions.reportUnsaved?.(key, { name: row.name, text: submission.text })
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
    // Already on its way (Enter, then the blur its focus move fires), or —
    // on blur — untouched.
    if (
      text === latest.current?.text ||
      (!explicit &&
        failed === null &&
        (text === base || text === settled?.text))
    ) {
      return true
    }
    // Emptying a counted cell is not a count of zero: put it back.
    if (text === '' && row.countedQuantity !== null) {
      setDraft(base)
      setConflict(null)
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
    latest.current = submission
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
      setClearing(true)
      // Clearing settles a failed count too; an edit typed since stays.
      if (failed !== null && draft.trim() === failed) setDraft('')
      resolveFailure()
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
              // Discard the edit, including one whose save failed.
              setDraft(base)
              setConflict(null)
              resolveFailure()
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
