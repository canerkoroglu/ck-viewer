// oxlint-disable-next-line import/no-unassigned-import -- stylesheet side-effect import (Vite injects it).
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { Map as MlMap, setWorkerUrl } from 'maplibre-gl'

/**
 * MapLibre bootstrap for the renderer. The worker is shipped as a Vite asset (works from file:// in
 * production and from the dev server, where the pre-bundled module cannot locate its sibling worker).
 */
setWorkerUrl(workerUrl)

export { MlMap }
