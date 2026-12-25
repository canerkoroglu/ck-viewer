import { Suspense, lazy, type ComponentProps } from 'react'
import type { MiniMap as MiniMapImpl } from './MiniMap'
import type { TrackMap as TrackMapImpl } from './TrackMap'

/**
 * The components that draw a map, loaded when the first one is shown: MapLibre is a third of the app's
 * code, and most sessions start in the grid. Import them from here, never directly (that would pull MapLibre into the
 * start-up bundle again).
 */

const Map = lazy(() => import('./MapView').then((m) => ({ default: m.MapView })))
const Mini = lazy(() => import('./MiniMap').then((m) => ({ default: m.MiniMap })))
const Track = lazy(() => import('./TrackMap').then((m) => ({ default: m.TrackMap })))

export function MapView() {
  return (
    <Suspense>
      <Map />
    </Suspense>
  )
}

/** The empty box keeps the layout steady until the map is there. */
export function MiniMap(props: ComponentProps<typeof MiniMapImpl>) {
  return (
    <Suspense fallback={<div className={props.className} />}>
      <Mini {...props} />
    </Suspense>
  )
}

export function TrackMap(props: ComponentProps<typeof TrackMapImpl>) {
  return (
    <Suspense fallback={<div className={props.className} />}>
      <Track {...props} />
    </Suspense>
  )
}
