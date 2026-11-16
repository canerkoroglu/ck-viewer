import type { Map as MlMap } from 'maplibre-gl'

/**
 * maplibre-gl 6 does not re-export the style-spec types; derive them from the constructor options. Type-only module
 * (no stylesheet/worker side effects), so style code stays importable from Node tests.
 */
export type StyleSpec = Exclude<NonNullable<ConstructorParameters<typeof MlMap>[0]['style']>, string>
export type LayerSpec = StyleSpec['layers'][number]
export type SourceSpec = StyleSpec['sources'][string]
