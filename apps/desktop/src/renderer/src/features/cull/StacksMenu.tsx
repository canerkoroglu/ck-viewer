import { Layers } from 'lucide-react'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { IconButton } from '../../components/ui'
import { toastError } from '../../lib/report'
import { pickBestShots, setAllExpanded, setCollapseStacks } from './stacks'

/** Status-bar menu for stacks (mounted by the shell next to the tile-style control). */

export async function stacksMenu(): Promise<void> {
  const [s, sum] = await Promise.all([rpc('settings.getAll', {}), rpc('stacks.summary', {})])
  const collapsed = s['grid.collapseStacks']
  const chosen = await native('menu.popup', {
    items: [
      { id: 'stacks:both', label: t('stacks.menu.showBoth'), type: 'checkbox', checked: !collapsed },
      { type: 'separator' },
      { id: 'stacks:expand', label: t('stacks.menu.expandAll'), enabled: collapsed },
      { id: 'stacks:collapse', label: t('stacks.menu.collapseAll'), enabled: collapsed },
      { type: 'separator' },
      { id: 'stacks:pick-best', label: t('stacks.menu.pickBestAll'), enabled: sum.byKind.burst > 0 },
      { type: 'separator' },
      { label: t('stacks.menu.summary', { rawJpeg: sum.byKind.raw_jpeg, burst: sum.byKind.burst, manual: sum.byKind.manual }), enabled: false },
      { id: 'stacks:settings', label: t('stacks.menu.settings') }
    ]
  })
  if (chosen === 'stacks:both') await setCollapseStacks(!collapsed)
  else if (chosen === 'stacks:expand') await setAllExpanded(true)
  else if (chosen === 'stacks:collapse') await setAllExpanded(false)
  else if (chosen === 'stacks:pick-best') await pickBestShots('all')
  else if (chosen === 'stacks:settings') useApp.getState().go({ view: 'settings', label: t('stacks.navSettings'), params: { section: 'Stacks' } })
}

export function StacksMenuButton() {
  return (
    <IconButton label={t('stacks.menu.button')} className="h-5 w-5" onClick={() => void stacksMenu().catch((e: unknown) => toastError(e, 'stacks.menu'))}>
      <Layers size={12} />
    </IconButton>
  )
}
