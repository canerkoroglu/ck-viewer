import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { registerPhotoMenu } from '../../components/contextMenu'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { Button } from '../../components/ui'
import { selectionCount, useApp } from '../../stores/app'
import type { FeatureModule, InspectorProps } from '../types'
import { DuplicatesView } from './DuplicatesView'
import { DupesSettings } from './DupesSettings'
import { findDuplicates } from './actions'

/** Duplicates (AI-02): sidebar entry with count, Duplicates view, "Find Duplicates" command/menu, inspector hint, settings. */

function DupesSidebar() {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    const load = () =>
      void rpc('dupes.summary', {})
        .then((s) => setCount(s.groups))
        .catch(logged('dupes.summary'))
    load()
    const offs = [onEvent('dupes.changed', load), onEvent('library.changed', load)]
    return () => offs.forEach((o) => o())
  }, [])
  return (
    <SidebarSection title={t('dupes.sidebarSection')}>
      <SidebarItem icon={<Copy size={14} />} tint="teal" label={t('dupes.title')} count={count || null} view="duplicates" />
    </SidebarSection>
  )
}

function DupInspector({ detail }: InspectorProps) {
  if (!detail?.dupGroupId) return null
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12px]">
      <Copy size={12} className="text-warn" />
      <span className="text-muted">{t('dupes.inspector.hasDuplicates')}</span>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        onClick={() => useApp.getState().go({ view: 'duplicates', label: t('dupes.title'), params: { photoIds: [detail.id] } })}
      >
        {t('dupes.inspector.review')}
      </Button>
    </div>
  )
}

export const feature: FeatureModule = {
  id: 'dupes',
  sidebar: [{ order: 90, Component: DupesSidebar }],
  views: { duplicates: DuplicatesView },
  inspector: [{ order: 76, Component: DupInspector }],
  // `title` is the stable section id (deep links, remembered section); `label` is what Settings shows.
  settings: [{ order: 36, title: 'Duplicates', label: 'dupes.title', Component: DupesSettings }],
  commands: { 'find-duplicates': () => void findDuplicates(false) },
  init() {
    registerPhotoMenu({
      items: () => {
        const n = selectionCount(useApp.getState())
        return [{ id: 'dupes:of-selection', label: n >= 2 ? t('dupes.menu.ofSelection') : t('dupes.menu.ofPhoto') }]
      },
      run: (id) => {
        if (id !== 'dupes:of-selection') return false
        void findDuplicates(true)
        return true
      }
    })
  }
}
