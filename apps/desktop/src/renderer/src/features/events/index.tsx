import type { FeatureModule } from '../types'
import { EventsSection, EventsView } from './EventsView'

/** Automatic events & trips (after-task #5). */
export const feature: FeatureModule = {
  id: 'events',
  sidebar: [{ order: 60, Component: EventsSection }],
  views: { events: EventsView }
}
