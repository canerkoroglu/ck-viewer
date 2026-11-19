/** Session undo stack for catalog-only operations (UI_UX §5 Undo). */

export interface UndoEntry {
  label: string
  undo(): void | Promise<void>
  redo(): void | Promise<void>
}

const MAX = 200
const done: UndoEntry[] = []
const undone: UndoEntry[] = []

let group: UndoEntry[] | null = null

export function pushUndo(e: UndoEntry): void {
  if (group) {
    group.push(e)
    return
  }
  done.push(e)
  if (done.length > MAX) done.shift()
  undone.length = 0
}

/**
 * Run `fn` and return the undo entries it pushes synchronously instead of stacking them (callers push them as one
 * combined entry with `pushUndoGroup`). Synchronous so concurrent requests never land in the capture.
 */
export function captureUndo<T>(fn: () => T): [T, UndoEntry[]] {
  const parts: UndoEntry[] = []
  const outer = group
  group = parts
  try {
    return [fn(), parts]
  } finally {
    group = outer
  }
}

/** One undo entry for several (undone in reverse order). */
export function pushUndoGroup(label: string, parts: UndoEntry[]): void {
  if (!parts.length) return
  pushUndo({
    label,
    undo: async () => {
      for (const p of [...parts].reverse()) await p.undo()
    },
    redo: async () => {
      for (const p of parts) await p.redo()
    }
  })
}

/**
 * A failing undo/redo (e.g. refused with CONFLICT while an import runs) puts the entry back, so the step can be
 * retried instead of silently disappearing from the stack.
 */
export async function undo(): Promise<{ label: string } | null> {
  const e = done.pop()
  if (!e) return null
  try {
    await e.undo()
  } catch (err) {
    done.push(e)
    throw err
  }
  undone.push(e)
  return { label: e.label }
}

export async function redo(): Promise<{ label: string } | null> {
  const e = undone.pop()
  if (!e) return null
  try {
    await e.redo()
  } catch (err) {
    undone.push(e)
    throw err
  }
  done.push(e)
  return { label: e.label }
}
