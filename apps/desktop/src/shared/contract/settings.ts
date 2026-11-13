import { z } from 'zod'
import { def } from './def'

/**
 * Catalog-scoped settings. Every key has a zod schema + default here (single source of truth).
 * Feature owners add their keys to SETTINGS_SCHEMA.
 */
export const SETTINGS_SCHEMA = {
  'app.firstRunDone': z.boolean().default(false),
  'metadata.writePolicy': z.enum(['catalog', 'sidecar', 'embedded']).default('sidecar'),
  'metadata.sidecarNaming': z.enum(['basename', 'fullname']).default('basename'),
  'faces.enabled': z.boolean().default(false),
  'faces.preset': z.enum(['strict', 'balanced', 'loose']).default('balanced'),
  'faces.highAccuracy': z.boolean().default(true),
  'faces.encryptVectors': z.boolean().default(true),
  'faces.writeXmpRegions': z.boolean().default(false),
  'semantic.enabled': z.boolean().default(false),
  'perf.workers': z.number().int().min(1).max(32).default(4),
  'perf.onlyWhenIdle': z.boolean().default(false),
  'perf.pauseOnBattery': z.boolean().default(true),
  'viewer.autoAdvance': z.boolean().default(false),
  'grid.thumbSize': z.number().int().min(64).max(480).default(180),
  'grid.square': z.boolean().default(true),
  'map.style': z.enum(['vector', 'raster', 'satellite']).default('vector'),
  'map.terrain': z.boolean().default(true),
  'map.buildings3d': z.boolean().default(true),
  'events.gapHours': z.number().min(1).max(168).default(8),
  'events.tripKm': z.number().min(10).max(5000).default(100),
  'privacy.offline': z.boolean().default(false)
} as const

export type SettingsKey = keyof typeof SETTINGS_SCHEMA
export type Settings = { [K in SettingsKey]: z.output<(typeof SETTINGS_SCHEMA)[K]> }

export const settingsMethods = {
  'settings.getAll': def<Settings>()(z.object({}).strict()),
  'settings.set': def<Settings>()(z.object({ key: z.string().max(80), value: z.unknown() }).strict())
}
