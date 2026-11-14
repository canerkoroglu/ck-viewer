import type { FeatureModule } from '../types'
import { useApp } from '../../stores/app'

export { TourHost } from './Tour'

/** First-run tour: Help › Take the Tour re-opens it. The overlay (`TourHost`) is rendered by App. */
export const feature: FeatureModule = {
  id: 'tour',
  commands: { tour: () => useApp.getState().set('tour', true) }
}
