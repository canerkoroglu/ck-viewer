import { useApp } from '../../stores/app'
import type { FeatureModule } from '../types'
import { stepFolder } from './actions'

/** Go to bar (Mod+G / Mod+Shift+O) and folder-tree navigation commands (File ▸ Go to Folder…, Next/Previous/Enclosing Folder). */
export const feature: FeatureModule = {
  id: 'goto',
  commands: {
    'go-to': () => useApp.getState().set('goto', !useApp.getState().goto),
    'next-folder': () => void stepFolder('next'),
    'prev-folder': () => void stepFolder('prev'),
    'parent-folder': () => void stepFolder('parent')
  }
}
