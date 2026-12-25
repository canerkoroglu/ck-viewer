import type { DragEvent } from 'react'
import { t } from '@shared/i18n'
import { addDroppedFolder } from './lib/actions'
import { installGlobalErrorJournal } from './lib/report'
import { useApp } from './stores/app'
import { initFeatures } from './features'
import { Toolbar } from './components/Toolbar'
import { Sidebar } from './components/Sidebar'
import { Inspector } from './components/Inspector'
import { StatusBar, Toasts } from './components/StatusBar'
import { Viewer } from './components/Viewer'
import { FirstRun } from './components/FirstRun'
import { PanelBoundary } from './components/ErrorBoundary'
import { QuickLook } from './features/viewer/QuickLook'
import { GotoBar } from './features/goto/GotoBar'
import { TourHost } from './features/tour'
import { MissingModelsHost } from './features/models/MissingModels'
import { useBoot, useSessionPersistence } from './app/session'
import { useQuerySync } from './app/querySync'
import { useKeyboard } from './app/keyboard'
import { Center } from './app/Center'

installGlobalErrorJournal()
initFeatures()

function onDrop(e: DragEvent) {
  if (!e.dataTransfer.files.length) return
  e.preventDefault()
  for (const f of Array.from(e.dataTransfer.files)) {
    const path = window.ck.pathForFile(f)
    if (path) void addDroppedFolder(path)
  }
}

export function App() {
  useBoot()
  useQuerySync()
  useSessionPersistence()
  useKeyboard()
  const sidebar = useApp((s) => s.sidebar)
  const inspector = useApp((s) => s.inspector)
  const viewerOpen = useApp((s) => s.viewerOpen)
  const quickLook = useApp((s) => s.quickLook)
  const goto = useApp((s) => s.goto)
  const nav = useApp((s) => s.nav)
  const view = nav.view
  const set = useApp((s) => s.set)

  return (
    <div className="flex h-full flex-col" onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      <PanelBoundary name={t('shell.panels.toolbar')}>
        <Toolbar />
      </PanelBoundary>
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <div className="w-[240px] shrink-0 border-r border-line bg-panel">
            <PanelBoundary name={t('shell.panels.sidebar')}>
              <Sidebar />
            </PanelBoundary>
          </div>
        )}
        <main className="min-w-0 flex-1 bg-bg" data-zone="center" tabIndex={-1}>
          {/* Navigating elsewhere clears a crashed view. */}
          <PanelBoundary name={view === 'browse' ? t('shell.panels.browser') : t('shell.panels.view', { view })} resetKey={nav}>
            <Center />
          </PanelBoundary>
        </main>
        {inspector && view === 'browse' && (
          <div className="w-[300px] shrink-0 border-l border-line bg-panel" data-zone="inspector" tabIndex={-1}>
            <PanelBoundary name={t('shell.panels.inspector')}>
              <Inspector />
            </PanelBoundary>
          </div>
        )}
      </div>
      <PanelBoundary name={t('shell.panels.statusBar')}>
        <StatusBar />
      </PanelBoundary>
      {quickLook && view === 'browse' && !viewerOpen && (
        <PanelBoundary name={t('shell.panels.quickLook')} overlay onDismiss={() => set('quickLook', false)}>
          <QuickLook />
        </PanelBoundary>
      )}
      {viewerOpen && (
        <PanelBoundary name={t('shell.panels.viewer')} overlay onDismiss={() => set('viewerOpen', false)}>
          <Viewer />
        </PanelBoundary>
      )}
      {goto && (
        <PanelBoundary name={t('shell.panels.goto')} overlay onDismiss={() => set('goto', false)}>
          <GotoBar />
        </PanelBoundary>
      )}
      <PanelBoundary name={t('shell.panels.notifications')} overlay onDismiss={() => useApp.setState({ toasts: [] })}>
        <Toasts />
      </PanelBoundary>
      <PanelBoundary name={t('shell.panels.firstRun')} overlay>
        <FirstRun />
      </PanelBoundary>
      <PanelBoundary name={t('shell.panels.tour')} overlay onDismiss={() => set('tour', false)}>
        <TourHost />
      </PanelBoundary>
      <PanelBoundary name={t('settings.models.missing.title')} overlay>
        <MissingModelsHost />
      </PanelBoundary>
    </div>
  )
}
