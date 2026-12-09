import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type {
  Announcements,
  DragEndEvent,
  UniqueIdentifier,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowLeftIcon, GripVerticalIcon, RotateCcwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  designOptionImageSrc,
  useDesignOptions,
} from './hooks/use-design-options'
import { useReorderDesignOptions } from './hooks/use-reorder-design-options'
import {
  arrangeCategory,
  reconcileDraft,
  reorderIds,
  sameOrder,
} from './lib/arrange-design-options'
import { DESIGN_CATEGORIES } from './lib/design-option-categories'
import type { DesignCategory, DesignOption } from './types/design-option'

/**
 * Drag-to-reorder board for the design catalog, one category at a time. The
 * tiles mirror the order form's picker so what staff arrange is what sales
 * will see. Moves stay local until Save, which sends the whole category in
 * one PUT; unsaved arrangements are kept per category while switching tabs.
 */
export function DesignOptionsArrangePage() {
  const { data: options = [], isLoading } = useDesignOptions()
  const reorder = useReorderDesignOptions()
  const [category, setCategory] = useState<DesignCategory>(
    DESIGN_CATEGORIES[0].key,
  )
  // Unsaved arrangements by category: ids of the active options, in order.
  const [drafts, setDrafts] = useState<Partial<Record<string, string[]>>>({})

  const arrangements = useMemo(
    () =>
      Object.fromEntries(
        DESIGN_CATEGORIES.map(({ key }) => [
          key,
          arrangeCategory(options, key),
        ]),
      ),
    [options],
  )

  const savedIdsFor = (key: string) =>
    arrangements[key].active.map((option) => option.id)
  const orderFor = (key: string) => {
    const draft = drafts[key]
    return draft
      ? reconcileDraft(draft, arrangements[key].active)
      : savedIdsFor(key)
  }
  const isDirty = (key: string) =>
    drafts[key] !== undefined && !sameOrder(orderFor(key), savedIdsFor(key))

  const { active, retired } = arrangements[category]
  const byId = useMemo(
    () => new Map(options.map((option) => [option.id, option])),
    [options],
  )
  const order = orderFor(category)
  const tiles = order
    .map((id) => byId.get(id))
    .filter((option): option is DesignOption => Boolean(option))
  const dirty = isDirty(category)

  const [draggingId, setDraggingId] = useState<string | null>(null)
  const dragging = draggingId ? byId.get(draggingId) : undefined
  // A small travel threshold keeps a plain click on the name bar from
  // starting a drag; the keyboard sensor gives space + arrows.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )
  const onDragEnd = ({ active: dragged, over }: DragEndEvent) => {
    setDraggingId(null)
    if (!over || dragged.id === over.id) return
    const next = arrayMove(
      order,
      order.indexOf(String(dragged.id)),
      order.indexOf(String(over.id)),
    )
    setDrafts((current) => ({ ...current, [category]: next }))
  }

  const save = async () => {
    const pending = reorder.mutateAsync({
      category,
      ids: reorderIds(order, retired),
    })
    const label = DESIGN_CATEGORIES.find((meta) => meta.key === category)?.label
    toast.promise(pending, {
      loading: `Saving the ${label} order...`,
      success: () => `${label} options will show in this order.`,
      error: (error) =>
        error instanceof ApiError && error.status === 409
          ? 'The options changed while you were arranging. Check the order and save again.'
          : 'Could not save this order. Please try again.',
    })
    try {
      await pending
    } catch {
      return
    }
    setDrafts(({ [category]: _saved, ...rest }) => rest)
  }

  const reset = () => setDrafts(({ [category]: _discarded, ...rest }) => rest)

  const labelOf = (id: UniqueIdentifier) =>
    byId.get(String(id))?.label ?? 'option'
  const announcements: Announcements = {
    onDragStart: ({ active: dragged }) =>
      `Picked up ${labelOf(dragged.id)}, position ${order.indexOf(String(dragged.id)) + 1} of ${order.length}.`,
    onDragOver: ({ active: dragged, over }) =>
      over
        ? `${labelOf(dragged.id)} is over position ${order.indexOf(String(over.id)) + 1} of ${order.length}.`
        : `${labelOf(dragged.id)} is not over a position.`,
    onDragEnd: ({ active: dragged, over }) =>
      over
        ? `${labelOf(dragged.id)} dropped at position ${order.indexOf(String(over.id)) + 1} of ${order.length}.`
        : `${labelOf(dragged.id)} dropped. The order did not change.`,
    onDragCancel: ({ active: dragged }) =>
      `Moving ${labelOf(dragged.id)} was cancelled.`,
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">
            Arrange Design Options
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            Drag an option by its name bar to move it. The order form shows each
            category in this order. With a keyboard, focus a name bar, press
            space, move with the arrow keys, and press space again.
          </p>
        </div>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link to="/design-options" />}
        >
          <ArrowLeftIcon className="h-4 w-4" />
          Back to list
        </Button>
      </div>

      <div
        role="tablist"
        aria-label="Design category"
        className="flex flex-wrap gap-1.5"
      >
        {DESIGN_CATEGORIES.map((meta) => {
          const selected = meta.key === category
          const unsaved = isDirty(meta.key)
          return (
            <button
              key={meta.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setCategory(meta.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
                selected
                  ? 'border-primary bg-accent text-accent-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {meta.label}
              <span className="text-xs tabular-nums text-muted-foreground">
                {arrangements[meta.key].active.length}
              </span>
              {unsaved && (
                <span
                  className="size-1.5 rounded-full bg-primary"
                  aria-label="unsaved changes"
                />
              )}
            </button>
          )
        })}
      </div>

      <div role="tabpanel" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {dirty
              ? 'You have unsaved changes in this category.'
              : 'Saved order.'}
          </p>
          <div className="flex gap-2">
            <Button
              variant="ghost"
              onClick={reset}
              disabled={!dirty || reorder.isPending}
            >
              <RotateCcwIcon className="h-4 w-4" />
              Reset
            </Button>
            <Button
              onClick={() => void save()}
              disabled={!dirty || reorder.isPending}
            >
              Save order
            </Button>
          </div>
        </div>

        {isLoading ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Loading options...
          </p>
        ) : active.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            No active options in this category yet.
          </p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={({ active: dragged }) =>
              setDraggingId(String(dragged.id))
            }
            onDragEnd={onDragEnd}
            onDragCancel={() => setDraggingId(null)}
            accessibility={{ announcements }}
          >
            <SortableContext items={order} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                {tiles.map((option, index) => (
                  <SortableTile
                    key={option.id}
                    option={option}
                    position={index + 1}
                  />
                ))}
              </div>
            </SortableContext>
            <DragOverlay>
              {dragging ? (
                <OptionTile
                  option={dragging}
                  position={order.indexOf(dragging.id) + 1}
                  lifted
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        )}

        {retired.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">Retired</h2>
            <p className="text-xs text-muted-foreground">
              Retired options are hidden from the order form. If one is
              restored, it goes back to the end of the list.
            </p>
            <div className="grid grid-cols-2 gap-3 opacity-60 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {retired.map((option) => (
                <OptionTile key={option.id} option={option} />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

function SortableTile({
  option,
  position,
}: {
  option: DesignOption
  position: number
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: option.id })
  return (
    <div
      ref={setNodeRef}
      style={
        {
          '--drag-transform': CSS.Translate.toString(transform) ?? 'none',
        } as CSSProperties
      }
      className={cn(
        '[transform:var(--drag-transform)]',
        // dnd-kit hands over a transition only while neighbours make room,
        // never at the drop, so tiles don't slide back after reordering.
        transition && 'transition-transform duration-200 ease-out',
        isDragging && 'opacity-40',
      )}
    >
      <OptionTile
        option={option}
        position={position}
        handle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Move ${option.label}, position ${position}`}
            className="flex w-full cursor-grab touch-none items-center gap-1.5 border-t bg-muted/40 px-2 py-1.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
          >
            <GripVerticalIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-start">
              {option.label}
            </span>
          </button>
        }
      />
    </div>
  )
}

/**
 * One option as the picker shows it. `handle` is the draggable name bar on
 * the board; without one (retired options, and the lifted copy that follows
 * the pointer) the name bar is plain text.
 */
function OptionTile({
  option,
  position,
  handle,
  lifted = false,
}: {
  option: DesignOption
  position?: number
  handle?: ReactNode
  lifted?: boolean
}) {
  const image = designOptionImageSrc(option)
  return (
    <div
      className={cn(
        'relative flex flex-col overflow-hidden rounded-md border bg-background',
        lifted && 'cursor-grabbing shadow-lg ring-2 ring-primary',
      )}
    >
      {position !== undefined && (
        <span className="absolute start-1.5 top-1.5 rounded bg-muted px-1.5 text-xs font-medium tabular-nums">
          {position}
        </span>
      )}
      {option.isDefault && (
        <Badge className="absolute end-1.5 top-1.5">Default</Badge>
      )}
      <div className="flex h-28 items-center justify-center p-3 pt-7">
        {image ? (
          <img
            src={image}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain"
          />
        ) : (
          <span className="text-center text-sm font-semibold text-muted-foreground">
            {option.label}
          </span>
        )}
      </div>
      {handle ?? (
        <div
          className={cn(
            'flex items-center gap-1.5 border-t px-2 py-1.5 text-sm',
            lifted && 'bg-muted/40',
          )}
        >
          {lifted && (
            <GripVerticalIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-start">
            {option.label}
          </span>
        </div>
      )}
    </div>
  )
}
