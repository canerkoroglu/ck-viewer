import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import { PanelBoundary } from '../../components/ErrorBoundary'

/**
 * Modal host for sheets opened from menus/commands (rename, export, AI requests). Mounted once into its own
 * root on <body>, so sheets work regardless of which panels are visible.
 */

type Render = (close: () => void) => ReactNode
interface SheetEntry {
  id: number
  render: Render
}

const useSheets = create<{ sheets: SheetEntry[] }>(() => ({ sheets: [] }))
let seq = 1

export function openSheet(render: Render): void {
  const id = seq++
  useSheets.setState((s) => ({ sheets: [...s.sheets, { id, render }] }))
}

function close(id: number): void {
  useSheets.setState((s) => ({ sheets: s.sheets.filter((x) => x.id !== id) }))
}

function Host() {
  const sheets = useSheets((s) => s.sheets)
  return (
    <>
      {sheets.map((s) => (
        <PanelBoundary key={s.id} name="this sheet" overlay onDismiss={() => close(s.id)}>
          {s.render(() => close(s.id))}
        </PanelBoundary>
      ))}
    </>
  )
}

let mounted = false
export function mountSheetHost(): void {
  if (mounted) return
  mounted = true
  const el = document.createElement('div')
  el.id = 'ck-sheet-host'
  document.body.appendChild(el)
  createRoot(el).render(<Host />)
}
