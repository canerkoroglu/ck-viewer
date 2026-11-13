/** Session undo stack for catalog-only operations (UI_UX §5 Undo). */

export interface UndoEntry {
  label: string
  undo(): void | Promise<void>
  redo(): void | Promise<void>
}

const MAX = 200
const done: UndoEntry[] = []
const undone: UndoEntry[] = []

export function pushUndo(e: UndoEntry): void {
  done.push(e)
  if (done.length > MAX) done.shift()
  undone.length = 0
}

export async function undo(): Promise<{ label: string } | null> {
  const e = done.pop()
  if (!e) return null
  await e.undo()
  undone.push(e)
  return { label: e.label }
}

export async function redo(): Promise<{ label: string } | null> {
  const e = undone.pop()
  if (!e) return null
  await e.redo()
  done.push(e)
  return { label: e.label }
}
