import { CalendarHeart } from 'lucide-react'
import { t } from '@shared/i18n'
import { SidebarItem } from '../../components/Sidebar'
import type { FeatureModule } from '../types'
import { MemoriesView } from './MemoriesView'

/** "For You" memories start screen (view `memories`) and its sidebar entry above Library. Launch behaviour (`app.startScreen`) lives in App.tsx. */

function ForYouSidebar() {
  return (
    <div className="mt-2">
      <SidebarItem icon={<CalendarHeart size={14} />} tint="pink" label={t('memories.forYou')} view="memories" />
    </div>
  )
}

export const feature: FeatureModule = {
  id: 'memories',
  sidebar: [{ order: -10, Component: ForYouSidebar }],
  views: { memories: MemoriesView }
}
