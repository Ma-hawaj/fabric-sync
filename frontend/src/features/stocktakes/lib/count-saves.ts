import { ApiError } from '@/lib/api'
import type { ItemKind } from '@/features/stock/types/stock'
import type { SaveCountInput } from '../types/stocktake'

/** What the server answers a save or a clear with: the version it took. */
export interface CountWritten {
  lineVersion?: number | null
}

/** The requests a store sends; the sheet points them at its mutations. */
export interface CountRunner {
  save: (input: SaveCountInput) => Promise<CountWritten | undefined>
  clear: (item: {
    itemKind: ItemKind
    itemId: string
  }) => Promise<CountWritten | undefined>
}

/** A count that failed to save, kept until it is saved, discarded or cleared. */
export interface UnsavedCount {
  name: string
  text: string
}

/** One item's saves, as a cell reads them. Replaced, never mutated. */
export interface CountSaveState {
  /** A save or clear of this item is in flight or queued. */
  saving: boolean
  /** The text of the latest one sent and not yet answered ('' for a clear). */
  pendingText: string | null
  /**
   * The newest line version a save or clear from this sheet was answered
   * with, and its text. A refetched row older than this is stale; one at it
   * is ours; one newer is someone else's.
   */
  lastVersion: number | null
  lastText: string | null
  /**
   * The newest server count this sheet has seen for the item, from an answer
   * to one of its saves or a row a cell was shown. A row older than this is
   * a stale read, whoever wrote it.
   */
  known: { version: number; text: string } | null
  /** The latest count that failed to save, and why. */
  failed: { text: string; message: string } | null
}

const IDLE: CountSaveState = {
  saving: false,
  pendingText: null,
  lastVersion: null,
  lastText: null,
  known: null,
  failed: null,
}

const NOT_SAVED = 'This count did not save.'

type Op =
  | { kind: 'save'; seq: number; text: string; input: SaveCountInput }
  | {
      kind: 'clear'
      seq: number
      item: { itemKind: ItemKind; itemId: string }
      resolve: () => void
      reject: (e: unknown) => void
    }

interface Item {
  queue: Op[]
  inFlight: Op | null
  /** The newest op that succeeded; an older failure is resolved by it. */
  succeeded: number
  failedSeq: number
  name: string
  state: CountSaveState
}

/**
 * Every count cell's saves for one sheet, kept per item and outside the cells
 * so they survive a row leaving the page (paging, filtering) and coming back.
 *
 * - An item's saves and clears go out one at a time, in the order sent.
 * - Each answer carries the line's version, so a cell can tell its own counts
 *   from stale reads and from other counters' later ones, even a clear.
 * - A failure belongs to its own submission: a later one succeeding resolves
 *   it, an earlier one finishing late does not.
 *
 * Cells subscribe to their own item, so a change re-renders one cell.
 */
export class CountSaves {
  runner: CountRunner | null = null
  private items = new Map<string, Item>()
  private listeners = new Map<string, Set<() => void>>()
  private summaryListeners = new Set<() => void>()
  private seq = 0
  private unsaved: ReadonlyMap<string, UnsavedCount> = new Map()

  get(key: string): CountSaveState {
    return this.items.get(key)?.state ?? IDLE
  }

  subscribe(key: string, listener: () => void): () => void {
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(listener)
    return () => set.delete(listener)
  }

  /** Counts whose latest save failed, by item key, with what was typed. */
  getUnsaved(): ReadonlyMap<string, UnsavedCount> {
    return this.unsaved
  }

  subscribeUnsaved(listener: () => void): () => void {
    this.summaryListeners.add(listener)
    return () => this.summaryListeners.delete(listener)
  }

  /** Queues a count of `text` (parsed as `input`) for the item. */
  save(key: string, name: string, text: string, input: SaveCountInput) {
    const item = this.item(key, name)
    this.enqueue(key, item, { kind: 'save', seq: ++this.seq, text, input })
  }

  /** Queues clearing the item's count; settles when the clear is answered. */
  clear(
    key: string,
    name: string,
    itemArg: { itemKind: ItemKind; itemId: string },
  ): Promise<void> {
    const item = this.item(key, name)
    return new Promise((resolve, reject) => {
      this.enqueue(key, item, {
        kind: 'clear',
        seq: ++this.seq,
        item: itemArg,
        resolve,
        reject,
      })
    })
  }

  /**
   * Records a row a cell was shown, if it is at least as new as anything
   * seen for the item (an equal version may carry the server's spelling of
   * our own count, "5.5" for "5.50").
   */
  observe(key: string, version: number, text: string) {
    const known = this.get(key).known
    if (
      known &&
      (version < known.version ||
        (version === known.version && text === known.text))
    )
      return
    this.update(key, this.item(key, this.items.get(key)?.name ?? ''), {
      known: { version, text },
    })
  }

  /** Forgets a failed count (Esc): it will not be saved. */
  discard(key: string) {
    const item = this.items.get(key)
    if (!item?.state.failed) return
    item.failedSeq = 0
    this.update(key, item, { failed: null })
  }

  private item(key: string, name: string): Item {
    let item = this.items.get(key)
    if (!item) {
      item = {
        queue: [],
        inFlight: null,
        succeeded: 0,
        failedSeq: 0,
        name,
        state: IDLE,
      }
      this.items.set(key, item)
    }
    item.name = name
    return item
  }

  private enqueue(key: string, item: Item, op: Op) {
    item.queue.push(op)
    this.update(key, item, {
      saving: true,
      pendingText: op.kind === 'save' ? op.text : '',
    })
    this.pump(key, item)
  }

  private pump(key: string, item: Item) {
    if (item.inFlight) return
    const op = item.queue.shift()
    if (!op) {
      this.update(key, item, { saving: false, pendingText: null })
      return
    }
    const runner = this.runner
    if (!runner) throw new Error('CountSaves used before it has a runner')
    item.inFlight = op
    const request =
      op.kind === 'save' ? runner.save(op.input) : runner.clear(op.item)
    request
      .then((written) => {
        const text = op.kind === 'save' ? op.text : ''
        const version = written?.lineVersion ?? null
        const patch: Partial<CountSaveState> = {}
        if (
          version !== null &&
          (item.state.lastVersion === null || version > item.state.lastVersion)
        ) {
          patch.lastVersion = version
          patch.lastText = text
          const known = item.state.known
          if (!known || version > known.version) patch.known = { version, text }
        }
        item.succeeded = Math.max(item.succeeded, op.seq)
        if (item.state.failed && item.failedSeq < op.seq) {
          item.failedSeq = 0
          patch.failed = null
        }
        this.update(key, item, patch)
        if (op.kind === 'clear') op.resolve()
      })
      .catch((e: unknown) => {
        if (op.kind === 'clear') {
          // A failed clear leaves the count as it was; the cell says so.
          op.reject(e)
          return
        }
        // Only a failure newer than anything that succeeded since is live.
        if (op.seq > item.succeeded && op.seq > item.failedSeq) {
          item.failedSeq = op.seq
          this.update(key, item, {
            failed: {
              text: op.text,
              message: e instanceof ApiError ? e.message : NOT_SAVED,
            },
          })
        }
      })
      .finally(() => {
        item.inFlight = null
        this.pump(key, item)
      })
  }

  private update(key: string, item: Item, patch: Partial<CountSaveState>) {
    const next = { ...item.state, ...patch }
    if (
      (Object.keys(patch) as (keyof CountSaveState)[]).every(
        (k) => next[k] === item.state[k],
      )
    ) {
      return
    }
    const failedChanged = next.failed !== item.state.failed
    item.state = next
    this.listeners.get(key)?.forEach((listener) => listener())
    if (failedChanged) {
      const unsaved = new Map(this.unsaved)
      if (next.failed)
        unsaved.set(key, { name: item.name, text: next.failed.text })
      else unsaved.delete(key)
      this.unsaved = unsaved
      this.summaryListeners.forEach((listener) => listener())
    }
  }
}
