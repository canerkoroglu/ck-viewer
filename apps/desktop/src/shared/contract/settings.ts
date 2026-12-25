import { z } from 'zod'
import { def } from './def'
import { RuleNodeSchema, SORT_KEYS, SourceSchema } from '../query'
import { FACE_THRESHOLD_PRESETS, FaceThresholdsSchema } from './people'
import { scanPatternProblem } from '../glob'

/** One `library.exclude` / `library.include` line: must compile, so a saved pattern can never stop scanning. */
const ScanPatternSchema = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => scanPatternProblem(p) === null, 'Invalid pattern: reversed […] range, unclosed “{” or too many “{…}” alternatives')

/** Browse view options remembered per folder/root (`view.perSource`) and as the folder default. */
export const ViewPrefsSchema = z
  .object({
    layout: z.enum(['grid', 'list', 'timeline']),
    sort: z
      .object({ key: z.enum(SORT_KEYS), dir: z.enum(['asc', 'desc']) })
      .strict()
      .nullable(),
    tileStyle: z.enum(['square', 'fit', 'justified', 'masonry']),
    thumbSize: z.number().int().min(64).max(480)
  })
  .strict()
export type ViewPrefs = z.infer<typeof ViewPrefsSchema>
/** Max folders remembered in `view.perSource` (least recently changed are dropped). */
export const VIEW_MEMORY_CAP = 500

/**
 * Catalog-scoped settings. Every key has a zod schema + default here (single source of truth).
 * Feature owners add their keys to SETTINGS_SCHEMA.
 */
export const SETTINGS_SCHEMA = {
  'app.firstRunDone': z.boolean().default(false),
  'metadata.writePolicy': z.enum(['catalog', 'sidecar', 'embedded']).default('sidecar'),
  'metadata.sidecarNaming': z.enum(['basename', 'fullname']).default('basename'),
  /** RATE-02: names written as XMP-xmp:Label for each colour label (and recognised when reading), for interop. */
  'metadata.labelNames': z
    .object({
      red: z.string().trim().min(1).max(60),
      yellow: z.string().trim().min(1).max(60),
      green: z.string().trim().min(1).max(60),
      blue: z.string().trim().min(1).max(60),
      purple: z.string().trim().min(1).max(60)
    })
    .strict()
    // Names must be told apart when reading (case-insensitive), or one colour would be read back as another.
    .refine((n) => new Set(Object.values(n).map((v) => v.toLowerCase())).size === Object.keys(n).length, { message: 'Colour label names must be unique' })
    .default({ red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' }),
  'faces.enabled': z.boolean().default(false),
  'faces.preset': z.enum(['strict', 'balanced', 'loose', 'custom']).default('balanced'),
  /** Per-model auto-assign / suggest / cluster thresholds used when `faces.preset` is 'custom' (advanced editor). */
  'faces.thresholds': z
    .object({ 'sface-2021dec': FaceThresholdsSchema, 'auraface-v1': FaceThresholdsSchema })
    .strict()
    .default({ 'sface-2021dec': FACE_THRESHOLD_PRESETS['sface-2021dec'].balanced, 'auraface-v1': FACE_THRESHOLD_PRESETS['auraface-v1'].balanced }),
  'faces.highAccuracy': z.boolean().default(true),
  'faces.encryptVectors': z.boolean().default(true),
  'faces.writeXmpRegions': z.boolean().default(false),
  /** YuNet detection score threshold (advanced). */
  'faces.detScore': z.number().min(0.3).max(0.95).default(0.6),
  'semantic.enabled': z.boolean().default(false),
  'perf.workers': z.number().int().min(1).max(32).default(4),
  'perf.onlyWhenIdle': z.boolean().default(false),
  'perf.pauseOnBattery': z.boolean().default(true),
  /** Hardware acceleration for AI models (CoreML / DirectML); off = CPU only. Applies to models loaded after a restart. */
  'perf.gpu': z.boolean().default(true),
  'viewer.autoAdvance': z.boolean().default(false),
  'map.style': z.enum(['vector', 'raster', 'satellite']).default('vector'),
  'map.terrain': z.boolean().default(true),
  'map.buildings3d': z.boolean().default(true),
  /** Disk budget (GB) for viewed map tiles (oldest fetched are evicted); offline area packs are not counted or evicted. */
  'map.cacheGB': z.number().min(0.25).max(64).default(2),
  /** Online place search (GEO-08): off by default; search text is sent to the provider below only when enabled. */
  'geo.onlineSearch': z.boolean().default(false),
  'geo.onlineProvider': z.enum(['photon', 'nominatim']).default('photon'),
  /** Geotag from GPX (GEO-09): last camera time zone (IANA or `UTC±hh:mm`; '' = this Mac's) and max gap, in minutes. */
  'geo.gpxTimeZone': z.string().max(64).default(''),
  'geo.gpxMaxGapMin': z.number().int().min(1).max(1440).default(5),
  'events.gapHours': z.number().min(1).max(168).default(8),
  'events.tripKm': z.number().min(10).max(5000).default(100),
  'privacy.offline': z.boolean().default(false),
  /** Hidden photos need Touch ID / the login password (macOS). Changed only through main (authenticated). */
  'privacy.lockHidden': z.boolean().default(false),
  /** Import from Card or Folder: last destination folder (written by Core only, never by the renderer). */
  'ingest.lastDest': z.string().max(4096).nullable().default(null),
  /** Import from Card or Folder: the options used last time. */
  'ingest.defaults': z
    .object({ folders: z.string().max(300), rename: z.string().min(1).max(300).nullable(), skipDuplicates: z.boolean(), eject: z.boolean() })
    .strict()
    .nullable()
    .default(null),
  'backup.schedule': z.enum(['off', 'daily', 'weekly']).default('daily'),
  'backup.keep': z.number().int().min(1).max(50).default(5),
  'fileops.renameTemplate': z.string().min(1).max(300).default('{date:YYYY-MM-DD}_{time:HHmmss}_{seq:3}'),
  /** Organize into Folders (LIB-09): last folder template and "remove empty folders" choice. */
  'fileops.organizeTemplate': z.string().min(1).max(300).default('{date:YYYY}/{date:YYYY-MM-DD}'),
  'fileops.organizeRemoveEmpty': z.boolean().default(true),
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
  /** On-device zero-shot tag suggestions from the semantic model (AI-04); runs while semantic search is on. */
  'ai.tagSuggestions': z.boolean().default(true),
  /** Ask at launch when a model the app needs is missing ("Don't ask again" turns it off). */
  'ai.askMissingModels': z.boolean().default(true),
  /** AI-05: caption every photo on this computer in the background (Florence-2; needs the model). Off by default. */
  'ai.localCaptions': z.boolean().default(false),
  /** Length of local captions: one sentence (`<CAPTION>`) or a paragraph (`<MORE_DETAILED_CAPTION>`). */
  'ai.captionDetail': z.enum(['short', 'detailed']).default('detailed'),
  /** AI-06: recognise text in every photo on this computer in the background (Florence-2; needs the model). Off by default. */
  'ai.ocr': z.boolean().default(false),
  /** "Accept all ≥ N%" floor for AI tag suggestions in the Tags panel (TAG-05), 0–1. */
  'tags.acceptAllMin': z.number().min(0.5).max(1).default(0.8),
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
  /** Disk budget (GB) for grid thumbnails in thumbs.sqlite (least recently used are evicted; re-rendered on demand). */
  'cache.thumbsGB': z.number().min(0.5).max(512).default(20),
  /** Disk budget (GB) for viewer previews (least recently used are evicted; re-rendered on demand). */
  'cache.previewsGB': z.number().min(0.5).max(512).default(10),
  /** View shown on launch: the last session (view, folder, filters, selection, scroll), All Photos, or "For You" memories. */
  'app.startScreen': z.enum(['last', 'browse', 'memories']).default('last'),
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
    .default([]),
  /** Grid shows one tile per stack (RAW+JPEG pair, burst, manual stack); off = "Show both RAW and JPEG" / every frame. */
  'grid.collapseStacks': z.boolean().default(true),
  /** Which file of a RAW+JPEG pair is the stack cover. */
  'stacks.rawJpegCover': z.enum(['jpeg', 'raw']).default('jpeg'),
  /** Stack RAW+JPEG pairs (same folder + same name) automatically. */
  'stacks.autoRawJpeg': z.boolean().default(true),
  /** Stack bursts (same camera, consecutive, visually similar) automatically. */
  'stacks.autoBursts': z.boolean().default(true),
  /** Max gap between consecutive burst frames, in seconds. */
  'stacks.burstGapSec': z.number().min(0.5).max(10).default(2),
  /** The suggested best shot (core/stacks/best.ts) is a burst's cover; never replaces a cover set by hand. Off = sharpest frame. */
  'stacks.bestAsCover': z.boolean().default(true),
  /** First-run tour (spotlight steps over the real UI) was shown or skipped. */
  'app.tourDone': z.boolean().default(false),
  /** Browse options per folder/root source, keyed by `sourceKey()` (`{"kind":"folder","id":7}`); `at` = last change. */
  'view.perSource': z
    .record(z.string().max(120), ViewPrefsSchema.extend({ at: z.number() }))
    .refine((m) => Object.keys(m).length <= VIEW_MEMORY_CAP, `at most ${VIEW_MEMORY_CAP} folders`)
    .default({}),
  /** "Use as Default for All Folders": options for folders without their own. Null = folders inherit the general view. */
  'view.folderDefault': ViewPrefsSchema.nullable().default(null),
  /**
   * Scanner/watcher exclude globs (LIB-02, see core/scan/patterns.ts): a pattern without `/` matches any folder or
   * file name, one with `/` (or starting with `/`) the path inside the library folder. Defaults: hidden items, NAS/Windows system folders,
   * app bundles and Lightroom/Photos/Aperture/Capture One libraries.
   */
  'library.exclude': z
    .array(ScanPatternSchema)
    .max(200)
    .default([
      '.*',
      '@eaDir',
      '$RECYCLE.BIN',
      'System Volume Information',
      'node_modules',
      '*.lrdata',
      '*.photoslibrary',
      '*.photolibrary',
      '*.aplibrary',
      '*.cocatalog',
      '*.app'
    ]),
  /** Include globs: when non-empty only matching media files are catalogued (folders are still walked). */
  'library.include': z.array(ScanPatternSchema).max(200).default([]),
  /** ⌥⇧-drag to Finder / other apps: resized JPEG copies generated into a temp folder (≤ 50 photos). */
  'drag.resized': z
    .object({
      longEdge: z.number().int().min(256).max(8192).default(2048),
      quality: z.number().int().min(30).max(100).default(85),
      metadata: z.enum(['all', 'strip_gps', 'none']).default('strip_gps')
    })
    .strict()
    .default({ longEdge: 2048, quality: 85, metadata: 'strip_gps' })
} as const

export type SettingsKey = keyof typeof SETTINGS_SCHEMA
export type Settings = { [K in SettingsKey]: z.output<(typeof SETTINGS_SCHEMA)[K]> }

export const settingsMethods = {
  'settings.getAll': def<Settings>()(z.object({}).strict()),
  'settings.set': def<Settings>()(z.object({ key: z.string().max(80), value: z.unknown() }).strict())
}
