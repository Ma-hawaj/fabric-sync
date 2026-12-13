import * as React from 'react'
import { useState } from 'react'
import { Loader2Icon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { parseCount } from '../lib/stocktake-schema'
import { formatQuantity } from '../lib/stocktake-labels'
import type { CountSaves } from '../lib/count-saves'
import type { SheetRow } from '../types/stocktake'

interface CountCellProps {
  row: SheetRow
  saves: CountSaves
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

/** The server's count as text, as the cell shows it. */
function countText(quantity: number | null) {
  return quantity === null ? '' : String(quantity)
}

/**
 * One row's count, saved on its own when the counter presses Enter or leaves
 * the field. The draft lives here, not in a sheet-wide form: a keystroke
 * re-renders this cell and nothing else, however long the sheet is. Saves
 * themselves live in the sheet's `CountSaves`, keyed by item, so they keep
 * their order and their failures across the row leaving the page.
 *
 * - Leaving an untouched cell saves nothing, nor does the blur that Enter's
 *   own focus move fires; Enter always saves, so a recount that finds the
 *   same quantity still restamps when it was counted.
 * - Each refetched row is placed by its line version against the newest
 *   version the sheet has seen for the item — from its own saves' answers
 *   and from rows already shown: older is a stale read (ignored, so neither
 *   the field nor Esc can fall back to it), and otherwise it is our own save
 *   or someone else's later count, which replaces the draft only when it
 *   holds no unsaved edit and is otherwise shown beside it. A row arriving
 *   while a save is in flight waits until the saves settle.
 * - Esc discards the edit, back to what is being saved if anything is, else
 *   to the server's count, and forgets a failed save.
 */
export const CountCell = React.memo(function CountCell({
  row,
  saves,
  readOnly,
}: CountCellProps) {
  const key = `${row.itemKind}:${row.itemId}`
  const state = React.useSyncExternalStore(
    React.useCallback(
      (listener) => saves.subscribe(key, listener),
      [saves, key],
    ),
    () => saves.get(key),
  )
  const version = row.lineVersion
  const known = state.known
  // The row is at least as new as anything this sheet has seen for the item
  // (our saves' answers, rows shown before). An older one is a stale read,
  // whoever wrote it, and the newest known count stands.
  const fresh = version !== null && (known === null || version >= known.version)
  const serverText =
    fresh || known === null ? countText(row.countedQuantity) : known.text
  const serverVersion = fresh ? version : (known?.version ?? null)
  // The newest count is one of our own saves.
  const ours = serverVersion !== null && serverVersion === state.lastVersion
  const serverMark = `${serverVersion}|${serverText}`
  React.useEffect(() => {
    if (fresh) saves.observe(key, version, serverText)
  }, [saves, key, fresh, version, serverText])

  // What is on its way wins over an older failure: it is newer.
  const [draft, setDraft] = useState(
    () => state.pendingText ?? state.failed?.text ?? serverText,
  )
  // The server's count the draft was last in step with.
  const [base, setBase] = useState(serverText)
  const [seen, setSeen] = useState(serverMark)
  // Someone else's count that arrived while this cell held an unsaved edit.
  const [conflict, setConflict] = useState<string | null>(null)
  // A count that can't be sent (invalid) or a clear that failed.
  const [localError, setLocalError] = useState<string | null>(null)
  const label = `Count for ${row.name}`
  // The text that was on its way while the saves were running, so that when
  // they settle a field still showing it can fall back to a failure the
  // store kept: a remounted cell shows a pending clear as '', and if that
  // clear fails the failed count it would have settled is still owed.
  const [settling, setSettling] = useState<string | null>(
    state.saving ? state.pendingText : null,
  )
  // The draft as this render leaves it: a restored failure below must be
  // what the server-count reconciliation after it compares against, or a
  // row that landed while the saves ran would overwrite it.
  let current = draft
  if (state.saving && state.pendingText !== settling) {
    setSettling(state.pendingText)
  } else if (!state.saving && settling !== null) {
    setSettling(null)
    // Anything newer that succeeded would have resolved the failure, so one
    // still here is the latest word, unless the field was edited since.
    if (state.failed && draft.trim() === settling) {
      current = state.failed.text
      setDraft(current)
    }
  }

  // A server count this cell hasn't dealt with (adjusting state while
  // rendering, not in an effect), looked at once the saves settle.
  if (serverMark !== seen && !state.saving) {
    const text = current.trim()
    setSeen(serverMark)
    setBase(serverText)
    if (ours) {
      // Our own count answered or refetched: normalise the draft only if it
      // still holds it; an edit typed since stays.
      if (text === state.lastText) setDraft(serverText)
      setConflict(null)
    } else if (
      text === serverText ||
      // A draft holding a count that failed to save is unsaved even when it
      // equals the old server count (a same-quantity recount).
      (text === base && text !== state.failed?.text)
    ) {
      // Someone else's later count (or clear), and nothing unsaved here.
      setDraft(serverText)
      setConflict(null)
    } else {
      setConflict(serverText)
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

  const error = localError ?? state.failed?.message ?? null

  /**
   * Validates the draft and queues saving it. `explicit` (Enter) saves even
   * an unchanged count; leaving the field saves only a change. Returns false
   * only when the draft is invalid — the save runs on, so Enter can move to
   * the next row without waiting for the server.
   */
  const commit = (explicit: boolean): boolean => {
    const text = draft.trim()
    // Read the store, not this render's snapshot: the blur Enter's focus
    // move fires comes before React has re-rendered.
    const now = saves.get(key)
    if (!explicit) {
      // While a count is on its way, only that count is "unchanged" (the
      // blur after Enter); a return to the old count must still be sent.
      if (now.saving) {
        if (text === now.pendingText) return true
      } else if (now.failed === null && text === base) {
        return true
      }
    }
    // Emptying a counted cell is not a count of zero: put it back.
    if (text === '' && base !== '') {
      setDraft(base)
      setConflict(null)
      return true
    }
    const parsed = parseCount(text)
    if (!parsed.ok) {
      setLocalError(parsed.error)
      return false
    }
    setConflict(null)
    setLocalError(null)
    saves.save(key, row.name, text, {
      itemKind: row.itemKind,
      itemId: row.itemId,
      countedQuantity: parsed.value,
    })
    return true
  }

  const clear = async () => {
    setLocalError(null)
    const before = draft
    const text = before.trim()
    // An edit typed since stays. A failed count is settled by the clear
    // succeeding (the store resolves it then), not before: if the clear
    // fails too, the failed count is still there and still holds confirm.
    const unedited = text === base || text === state.failed?.text
    if (unedited) setDraft('')
    try {
      await saves.clear(key, row.name, {
        itemKind: row.itemKind,
        itemId: row.itemId,
      })
    } catch (e) {
      if (unedited) setDraft(before)
      setLocalError(
        e instanceof ApiError ? e.message : 'Could not clear this count.',
      )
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
            serverText !== '' && 'font-medium',
          )}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setLocalError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              if (commit(true)) focusNext(e.currentTarget)
            } else if (e.key === 'Escape') {
              // Discard the edit, including one whose save failed: back to
              // what is being saved, if anything is, else the server's count.
              const now = saves.get(key)
              setDraft(now.saving ? (now.pendingText ?? base) : base)
              setConflict(null)
              setLocalError(null)
              saves.discard(key)
            }
          }}
          onBlur={() => commit(false)}
        />
        {state.saving ? (
          <Loader2Icon
            aria-label="Saving"
            className="h-4 w-4 animate-spin text-muted-foreground"
          />
        ) : (
          serverText !== '' && (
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
