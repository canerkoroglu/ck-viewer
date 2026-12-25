import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { SidebarItem } from '../../components/Sidebar'
import { useApp } from '../../stores/app'
import type { FeatureModule } from '../types'
import { TrashView } from './TrashView'

/** Recently Deleted: sidebar row right under the Library items (hidden while empty) and the `trash` view. */

function TrashSidebarItem() {
  const [count, setCount] = useState(0)
  const active = useApp((s) => s.nav.view === 'trash')
  useEffect(() => {
    const load = () => void rpc('trash.count', {}).then(setCount).catch(logged('trash.count'))
    load()
    const offs = [onEvent('trash.changed', load), onEvent('library.changed', load)]
    return () => offs.forEach((o) => o())
  }, [])
  if (!count && !active) return null
  return <SidebarItem icon={<Trash2 size={14} />} tint="gray" label={t('trash.title')} count={count || null} view="trash" />
}

export const feature: FeatureModule = {
  id: 'trash',
  sidebar: [{ order: 1, Component: TrashSidebarItem }],
  views: { trash: TrashView }
}
