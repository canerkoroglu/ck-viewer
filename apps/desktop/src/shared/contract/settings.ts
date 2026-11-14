import { z } from 'zod'
import { def } from './def'
import { RuleNodeSchema, SourceSchema } from '../query'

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
  /** YuNet detection score threshold (advanced). */
  'faces.detScore': z.number().min(0.3).max(0.95).default(0.6),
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
  'privacy.offline': z.boolean().default(false),
  'backup.schedule': z.enum(['off', 'daily', 'weekly']).default('daily'),
  'backup.keep': z.number().int().min(1).max(50).default(5),
  'fileops.renameTemplate': z.string().min(1).max(300).default('{date:YYYY-MM-DD}_{time:HHmmss}_{seq:3}'),
  'export.defaults': z
    .object({
      mode: z.enum(['original', 'jpeg']).default('jpeg'),
      longEdge: z.number().int().min(128).max(16000).default(2048),
      quality: z.number().int().min(30).max(100).default(85),
      metadata: z.enum(['all', 'strip_gps', 'none']).default('strip_gps'),
      template: z.string().min(1).max(300).default('{name}')
    })
    .default({ mode: 'jpeg', longEdge: 2048, quality: 85, metadata: 'strip_gps', template: '{name}' }),
  'llm.defaultProviderId': z.number().int().positive().nullable().default(null),
  /** Tag quick slots for Alt+1…Alt+9 (index 0 = Alt+1); null = empty slot. */
  'tags.quickSlots': z.array(z.number().int().positive().nullable()).max(9).default([]),
  /** Home location for trip detection; null = detect from the library (or the system time zone). */
  'events.home': z
    .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), label: z.string().max(200).optional() })
    .strict()
    .nullable()
    .default(null),
  /** Default relevance floor for semantic search (SigLIP cosine; calibrated: subjects ≥ 0.08, unrelated ≤ 0.06). */
  'semantic.minScore': z.number().min(0).max(0.3).default(0.07),
  /** Rescan duplicates automatically when hashes, thumbnails or embeddings change. */
  'dupes.autoScan': z.boolean().default(true),
  /** Max dHash Hamming distance (of 64 bits) for visual duplicates (resized / re-encoded copies). */
  'dupes.contentDistance': z.number().int().min(0).max(8).default(6),
  /** Embedding cosine for "similar shots" (near duplicates). */
  'dupes.nearThreshold': z.number().min(0.85).max(0.995).default(0.95),
  /** Capture-time window for similar shots, in minutes. */
  'dupes.nearWindowMin': z.number().min(0.5).max(1440).default(10),
  /** Disk budget (GB) for full-resolution decodes served as ck://full (LRU). */
  'media.fullCacheGB': z.number().min(0.5).max(256).default(4),
  /** Disk budget (GB) for H.264 playback proxies of videos Chromium cannot play (LRU). */
  'media.proxyCacheGB': z.number().min(0.5).max(512).default(8),
  /** View shown on launch: the grid (All Photos) or the "For You" memories screen. */
  'app.startScreen': z.enum(['browse', 'memories']).default('browse'),
  /**
   * Saved searches (Go to bar). `smartId` = backed by a smart album (state representable as rules); otherwise
   * the source + filters + search text are restored as-is (similar / semantic / selection sources).
   */
  'search.saved': z
    .array(
      z
        .object({
          id: z.string().min(1).max(40),
          name: z.string().min(1).max(200),
          smartId: z.number().int().positive().nullable(),
          source: SourceSchema,
          rules: RuleNodeSchema.nullable(),
          text: z.string().max(1000),
          createdAt: z.number()
        })
        .strict()
    )
    .max(500)
    .default([])
} as const

export type SettingsKey = keyof typeof SETTINGS_SCHEMA
export type Settings = { [K in SettingsKey]: z.output<(typeof SETTINGS_SCHEMA)[K]> }

export const settingsMethods = {
  'settings.getAll': def<Settings>()(z.object({}).strict()),
  'settings.set': def<Settings>()(z.object({ key: z.string().max(80), value: z.unknown() }).strict())
}
