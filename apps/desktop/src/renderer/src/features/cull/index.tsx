import { ListChecks } from 'lucide-react'
import type { MenuItemSpec } from '@shared/native'
import { t as tr } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { isTypingTarget } from '../../lib/dom'
import { registerPhotoMenu } from '../../components/contextMenu'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { selectionCount, useApp } from '../../stores/app'
import type { FeatureModule } from '../types'
import { CullView } from './CullView'
import { StacksSettings } from './StacksSettings'
import { startCull } from './actions'
import {
  focusedTile,
  openStack,
  pickBestShots,
  removeSelectionFromStack,
  setAllExpanded,
  setCollapseStacks,
  setFocusedAsCover,
  stackSelection,
  toggleFocusedStack,
  toggleStack,
  unstackSelection
} from './stacks'

/**
 * Culling & stacks (BRW-12): pick/reject culling mode (view `cull`), stack badges/expansion in the grid (badge
 * click or G; Shift+G opens the stack), manual stack / unstack / set cover, Settings → Stacks, status-bar menu
 * (StacksMenuButton, mounted by the shell).
 */

function CullSidebar() {
  return (
    <SidebarSection title={tr('cull.sidebarSection')}>
      <SidebarItem icon={<ListChecks size={14} />} tint="green" label={tr('cull.sidebarItem')} view="cull" />
    </SidebarSection>
  )
}

const MENU_PREFIX = 'cull:'

function menuItems(): MenuItemSpec[] {
  const st = useApp.getState()
  const n = selectionCount(st)
  const t = focusedTile()
  const items: MenuItemSpec[] = [{ id: 'cull:start', label: n >= 2 ? tr('cull.menu.startMany', { count: n }) : tr('cull.menu.start') }]
  if (t?.stackId !== undefined) {
    const stack: MenuItemSpec[] = []
    if (t.stackHead || t.stackOpen)
      stack.push({ id: 'cull:toggle', label: t.stackOpen ? tr('stacks.menu.collapse') : tr('stacks.menu.expand'), accelerator: 'G' })
    stack.push(
      { id: 'cull:open', label: tr('stacks.menu.open'), accelerator: 'Shift+G' },
      { id: 'cull:stack-cull', label: tr('stacks.menu.cull') },
      { id: 'cull:cover', label: tr('stacks.menu.setCover') },
      { id: 'cull:remove', label: tr('stacks.menu.remove') },
      { id: 'cull:unstack', label: tr('stacks.menu.unstack') }
    )
    if (t.stackKind === 'burst') stack.push({ type: 'separator' }, { id: 'cull:pick-best', label: tr('stacks.menu.pickBest') })
    items.push({ label: tr('stacks.menu.stack'), submenu: stack })
  }
  if (n >= 2) items.push({ id: 'cull:stack', label: tr('stacks.menu.stackMany', { count: n }) })
  return items
}

function runMenu(id: string): boolean {
  if (!id.startsWith(MENU_PREFIX)) return false
  const t = focusedTile()
  switch (id) {
    case 'cull:start':
      void startCull()
      break
    case 'cull:toggle':
      if (t) void toggleStack(t)
      break
    case 'cull:open':
      if (t?.stackId !== undefined) openStack(t.stackId, t.stackKind)
      break
    case 'cull:stack-cull':
      if (t?.stackId !== undefined) void startCull(t.stackId)
      break
    case 'cull:cover':
      setFocusedAsCover()
      break
    case 'cull:remove':
      removeSelectionFromStack()
      break
    case 'cull:unstack':
      unstackSelection()
      break
    case 'cull:stack':
      stackSelection()
      break
    case 'cull:pick-best':
      void pickBestShots('selection')
      break
  }
  return true
}

async function toggleCollapse(): Promise<void> {
  try {
    const s = await rpc('settings.getAll', {})
    await setCollapseStacks(!s['grid.collapseStacks'])
  } catch (e) {
    toastError(e, 'stacks.collapse')
  }
}

function onKey(e: KeyboardEvent): void {
  if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'g' && e.key !== 'G')) return
  const st = useApp.getState()
  if (st.nav.view !== 'browse' || st.viewerOpen || st.quickLook || st.palette || st.goto || st.shortcuts) return
  e.preventDefault()
  if (e.shiftKey) {
    const t = focusedTile()
    if (t?.stackId !== undefined) openStack(t.stackId, t.stackKind)
  } else toggleFocusedStack()
}

export const feature: FeatureModule = {
  id: 'cull',
  sidebar: [{ order: 85, Component: CullSidebar }],
  views: { cull: CullView },
  settings: [{ order: 37, title: 'Stacks', label: 'stacks.settings.title', Component: StacksSettings }],
  commands: {
    cull: () => void startCull(),
    'toggle-stacks': () => void toggleCollapse(),
    'stack-selection': stackSelection,
    'unstack-selection': unstackSelection,
    'expand-stacks': () => void setAllExpanded(true),
    'collapse-stacks': () => void setAllExpanded(false),
    'pick-best-shots': () => void pickBestShots('selection')
  },
  init() {
    registerPhotoMenu({ items: menuItems, run: runMenu })
    window.addEventListener('keydown', onKey)
  }
}
