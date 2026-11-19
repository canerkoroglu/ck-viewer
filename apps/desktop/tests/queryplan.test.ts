import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { RULE_FIELDS, type QuerySpec, type RuleField } from '@shared/query'
import { core } from '../src/core/ctx'
import { openQuery } from '../src/core/query'
import { createSyntheticCatalog, type SynthCatalog } from '../bench/synthetic'
import { init as initShows } from '../src/core/features/shows'

/**
 * Query plans of the grid query (`openQuery` → `SELECT p.id, p.taken_local FROM photos p WHERE … ORDER BY …`) on a
 * seeded synthetic catalog: every rule field that has an index must reach `photos` through it (SEARCH by index or
 * rowid lookups driven by an indexed subquery), never by walking every photo. The SQL is captured from the real
 * engine, so source rules, the implicit `hidden = 0` filter and sort order are exactly what the app runs. Checked both
 * on a fresh catalog (no sqlite_stat1) and after ANALYZE (what `PRAGMA optimize` at shutdown produces over time).
 */

let cat: SynthCatalog
let captured: { sql: string; params: unknown[] }[] = []
const GRID_SQL = 'SELECT p.id, p.taken_local FROM photos p WHERE '

interface Case {
  name: string
  spec: (c: SynthCatalog) => QuerySpec
  /** Plan detail that proves the index is used. */
  uses: RegExp
}

const ALL = { kind: 'builtin', key: 'all' } as const
const rules = (r: QuerySpec['rules']): QuerySpec => ({ source: ALL, rules: r })

/** Fields with an index, the common forms the UI produces (sidebar sources, filter bar, search syntax). */
const INDEXED: Partial<Record<RuleField, Case[]>> = {
  rating: [
    {
      name: 'rating >= 4',
      spec: () => rules({ field: 'rating', cmp: '>=', value: 4 }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_rating \(rating>\?\)/
    }
  ],
  label: [
    { name: 'label = red', spec: () => rules({ field: 'label', cmp: '=', value: 'red' }), uses: /SEARCH p USING INDEX ix_photos_label \(color_label=\?\)/ },
    {
      name: 'label in',
      spec: () => rules({ field: 'label', cmp: 'in', value: ['red', 'blue'] }),
      uses: /SEARCH p USING INDEX ix_photos_label \(color_label=\?\)/
    }
  ],
  flag: [{ name: 'Picks', spec: () => ({ source: { kind: 'builtin', key: 'picks' } }), uses: /SEARCH p USING INDEX ix_photos_flag \(flag=\?\)/ }],
  // Partial index holding only favourites: scanning it reads favourites only.
  favorite: [{ name: 'Favorites', spec: () => ({ source: { kind: 'builtin', key: 'favorites' } }), uses: /SCAN p USING INDEX ix_photos_favorite/ }],
  taken: [
    {
      name: 'year source',
      spec: () => ({ source: { kind: 'year', year: 2023 } }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_taken \(taken_local>\? AND taken_local<\?\)/
    },
    {
      name: 'month source',
      spec: () => ({ source: { kind: 'year', year: 2024, month: 5 } }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_taken \(taken_local>\? AND taken_local<\?\)/
    },
    {
      name: 'taken between',
      spec: () => rules({ field: 'taken', cmp: 'between', value: [Date.UTC(2020, 0, 1), Date.UTC(2020, 11, 31)] }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_taken \(taken_local>\? AND taken_local<\?\)/
    },
    {
      name: 'taken within 30 days',
      spec: () => rules({ field: 'taken', cmp: 'within_days', value: 30 }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_taken \(taken_local>\?\)/
    }
  ],
  imported: [
    {
      name: 'Recently imported',
      spec: () => ({ source: { kind: 'builtin', key: 'recent_imported' } }),
      uses: /SEARCH p USING (COVERING )?INDEX ix_photos_imported/
    }
  ],
  tag: [
    {
      name: 'tag source (with descendants)',
      spec: (c) => ({ source: { kind: 'tag', id: c.topTagId } }),
      uses: /SEARCH pt USING COVERING INDEX ix_photo_tags_tag \(tag_id=\? AND status=\?\)/
    },
    {
      name: 'tag:beach',
      spec: () => ({ source: ALL, text: 'tag:beach' }),
      uses: /SEARCH pt USING COVERING INDEX ix_photo_tags_tag \(tag_id=\? AND status=\?\)/
    }
  ],
  person: [
    { name: 'person source', spec: (c) => ({ source: { kind: 'person', id: c.topPersonId } }), uses: /SEARCH pp USING PRIMARY KEY \(person_id=\?\)/ },
    { name: 'person:"Anna Albrecht"', spec: () => ({ source: ALL, text: 'person:"Anna Albrecht"' }), uses: /SEARCH people USING COVERING INDEX ix_people_name/ }
  ],
  album: [
    {
      name: 'album source',
      spec: (c) => ({ source: { kind: 'album', id: c.albumId } }),
      uses: /SEARCH ap USING (COVERING )?(INDEX ix_album_photos_order|PRIMARY KEY) \(album_id=\?\)/
    }
  ],
  folder: [
    {
      name: 'folder source (recursive)',
      spec: (c) => ({ source: { kind: 'folder', id: c.yearFolderId, recursive: true } }),
      uses: /SEARCH f USING INDEX ux_files_path \(folder_id=\?\)/
    },
    {
      name: 'folder source (direct)',
      spec: (c) => ({ source: { kind: 'folder', id: c.sessionFolderId, recursive: false } }),
      uses: /SEARCH f USING INDEX ux_files_path \(folder_id=\?\)/
    }
  ],
  // R*Tree constraint string (e.g. `2:D0B1D2B3`): the box is pushed into the spatial index.
  bbox: [
    {
      name: 'map box',
      spec: (c) => ({ source: { kind: 'bbox', minLat: c.bbox[0], minLon: c.bbox[1], maxLat: c.bbox[2], maxLon: c.bbox[3] } }),
      uses: /SCAN g VIRTUAL TABLE INDEX 2:[A-F]\d/
    }
  ],
  direction: [
    {
      name: 'heading range',
      spec: () => rules({ field: 'direction', cmp: 'between', value: [80, 100] }),
      uses: /SEARCH m USING (COVERING )?INDEX ix_meta_gps_dir \(gps_dir>\? AND gps_dir<\?\)/
    }
  ],
  text: [{ name: 'free text', spec: () => ({ source: ALL, text: 'beach' }), uses: /SCAN photos_fts VIRTUAL TABLE INDEX 0:M/ }],
  event: [{ name: 'event source', spec: (c) => ({ source: { kind: 'event', id: c.eventId } }), uses: /SEARCH p USING INDEX ix_photos_event \(event_id=\?\)/ }],
  duplicate: [
    {
      name: 'is duplicate',
      spec: () => rules({ field: 'duplicate', cmp: '=', value: 'any' }),
      uses: /SEARCH g USING COVERING INDEX ix_dup_groups_open \(resolved=\?\)/
    },
    {
      name: 'exact duplicates',
      spec: () => rules({ field: 'duplicate', cmp: '=', value: 'exact' }),
      uses: /SEARCH g USING COVERING INDEX ix_dup_groups_open \(resolved=\? AND kind=\?\)/
    }
  ],
  root: [{ name: 'root source', spec: () => ({ source: { kind: 'root', id: 2 } }), uses: /SEARCH d USING COVERING INDEX ux_folders_path \(root_id=\?\)/ }],
  ai_label: [
    {
      name: 'AI label',
      spec: () => rules({ field: 'ai_label', cmp: '=', value: 'dog' }),
      uses: /SEARCH al USING COVERING INDEX ix_ai_labels_label \(label=\? AND score>\?\)/
    }
  ],
  custom_label: [
    {
      name: 'custom label',
      spec: () => rules({ field: 'custom_label', cmp: 'has', value: [1] }),
      uses: /SEARCH pcl USING COVERING INDEX ix_pcl_label \(label_id=\?\)/
    }
  ],
  // Event details: the folded keys seek their partial indexes; matching photos are then looked up by id.
  event_name: [
    {
      name: 'show name',
      spec: () => rules({ field: 'event_name', cmp: '=', value: 'Şebnem Ferah' }),
      uses: /SEARCH d USING COVERING INDEX ix_event_details_name \(name_fold=\?\)/
    },
    {
      name: 'Shows source',
      spec: () => ({ source: { kind: 'show', name: 'Şebnem Ferah', date: '2026-11-17' } }),
      uses: /SEARCH d USING COVERING INDEX ix_event_details_name \(name_fold=\?\)/
    }
  ],
  event_cast: [
    {
      name: 'cast member',
      spec: () => rules({ field: 'event_cast', cmp: 'has', value: ['Şebnem Ferah'] }),
      uses: /SEARCH c USING COVERING INDEX ix_event_cast_name \(name_fold=\?\)/
    }
  ],
  event_venue: [
    {
      name: 'venue',
      spec: () => rules({ field: 'event_venue', cmp: '=', value: 'Küçük Çiftlik Park' }),
      uses: /SEARCH d USING (COVERING )?INDEX ix_event_details_venue \(venue_fold=\?\)/
    }
  ],
  event_city: [
    {
      name: 'event city',
      spec: () => rules({ field: 'event_city', cmp: '=', value: 'İstanbul' }),
      uses: /SEARCH d USING (COVERING )?INDEX ix_event_details_city \(city_fold=\?\)/
    }
  ],
  event_date: [
    {
      name: 'event month',
      spec: () => rules({ field: 'event_date', cmp: 'month', value: '2026-11' }),
      uses: /SEARCH d USING (COVERING )?INDEX ix_event_details_(date|name) \(event_date>\? AND event_date<\?\)/
    }
  ],
  // Stack members / selections.
  ids: [{ name: 'stack source', spec: () => ({ source: { kind: 'stack', id: 1 } }), uses: /SCAN json_each VIRTUAL TABLE/ }]
}

/**
 * Fields that intentionally visit every (visible) photo, in `ix_photos_taken` order so no sort is needed. Negated
 * forms of indexed fields (`not_has`, `!=`, `flag = none`, `label = none`) scan too: an anti-join or a predicate true
 * for most photos has nothing selective to seek on.
 */
const SCANS: Partial<Record<RuleField, string>> = {
  hidden: 'every grid query already filters hidden = 0 via the partial indexes; hidden itself is rarely selective',
  media_type: 'low cardinality (image/raw/video); an index would not beat the ordered scan',
  format: 'low cardinality; usually combined with selective filters',
  viewed: 'ix_photos_viewed exists; the planner may still prefer the ordered scan (Recently viewed sorts by last_viewed_at)',
  camera: 'value is computed (make + model) in a correlated subquery; contains/LIKE cannot seek',
  lens: 'LIKE contains/starts on a correlated subquery',
  iso: 'per-photo metadata lookup (photo_metadata PK); filter-bar refinement, not a sidebar source',
  focal: 'coalesce(focal_35mm, focal_mm) is computed per photo',
  aperture: 'per-photo metadata lookup',
  exposure: 'per-photo metadata lookup',
  has_gps: 'boolean with ~20 % selectivity; the bbox field is the indexed spatial filter',
  has_faces: 'boolean on face_count',
  face_count: 'numeric comparison on a column without index',
  unnamed_faces: 'EXISTS probe per photo on ix_faces_photo',
  country: 'per-photo location lookup; ISO-name matching expands to several codes and the IPTC field',
  admin1: 'per-photo location lookup with text comparison',
  city: 'per-photo location lookup with text comparison',
  filename: 'LIKE contains on the primary file name',
  event_type: 'six values; reads photo_event_details (photos with event details only), no index on the type',
  size: 'per-photo primary-file lookup',
  width: 'numeric comparison on a column without index',
  height: 'numeric comparison on a column without index',
  megapixels: 'computed from width × height',
  blur: 'numeric comparison on a column without index',
  exposure_quality: 'severity threshold on columns without index (filter-bar / search refinement)',
  has_text: 'EXISTS probe per photo on ix_ai_desc_photo (photo_id, kind)',
  missing: 'EXISTS probe per photo; the Missing view is small and rare'
}

function planOf(sql: string, params: unknown[]): string[] {
  return (cat.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail) // EXPLAIN QUERY PLAN row shape
}

async function gridPlan(spec: QuerySpec): Promise<string[]> {
  captured = []
  await openQuery(spec, new AbortController().signal)
  expect(captured, 'openQuery issued one grid query').toHaveLength(1)
  return planOf(captured[0].sql, captured[0].params)
}

beforeAll(() => {
  cat = createSyntheticCatalog(':memory:', { photos: 10_000, seed: 7 })
  initShows()
  const prepare = cat.db.prepare.bind(cat.db)
  vi.spyOn(cat.db, 'prepare').mockImplementation((source: string) => {
    const st = prepare(source)
    if (!source.startsWith(GRID_SQL)) return st
    const all = st.all.bind(st)
    st.all = (...params: unknown[]) => {
      captured.push({ sql: source, params })
      return all(...params)
    }
    return st
  })
})

afterAll(() => {
  vi.restoreAllMocks()
  cat.db.close()
})

describe('grid query plans', () => {
  it('documents every rule field as indexed or intentionally scanning', () => {
    const covered = [...Object.keys(INDEXED), ...Object.keys(SCANS)].sort()
    expect(covered).toEqual([...RULE_FIELDS].sort())
  })

  for (const stats of ['analyzed', 'fresh'] as const) {
    describe(`${stats} catalog`, () => {
      beforeAll(() => {
        if (stats === 'fresh') cat.db.exec('DROP TABLE IF EXISTS sqlite_stat1; ANALYZE sqlite_schema')
      })
      for (const [field, cases] of Object.entries(INDEXED))
        for (const c of cases ?? [])
          it(`${field}: ${c.name}`, async () => {
            const plan = await gridPlan(c.spec(cat))
            const text = plan.join('\n')
            expect(text, 'expected index in plan').toMatch(c.uses)
            // Walking photos is only acceptable through a partial index that holds exactly the matches.
            const scans = plan.filter((d) => /^SCAN p\b/.test(d) && !/^SCAN p USING INDEX ix_photos_favorite\b/.test(d))
            expect(scans, text).toEqual([])
          })
    })
  }

  it('the catalog is seeded with realistic volumes', () => {
    expect(core.sql).toBe(cat.sql)
    expect(cat.counts.photos).toBe(10_000)
    expect(cat.counts.gps / cat.counts.photos).toBeGreaterThan(0.1)
    expect(cat.counts.tags).toBe(2000)
    expect(cat.counts.dup_groups).toBeGreaterThan(0)
  })
})
