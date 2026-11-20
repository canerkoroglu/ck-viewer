import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { BUILTIN_KEYS, RULE_FIELDS, and, type RuleField, type RuleLeaf, type RuleNode } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import { builtinRule, compileRule } from '../src/core/rules-sql'
import { foldText, showRule } from '@shared/event-details'

/** Rule AST → SQL compiler and structured search syntax, executed against a real catalog schema. */

const APP = join(__dirname, '..')
let db: Database.Database

/** Representative leaves for every field (several comparisons where the compiler branches). */
const SAMPLES: Record<RuleField, RuleLeaf[]> = {
  rating: [
    { field: 'rating', cmp: '>=', value: 4 },
    { field: 'rating', cmp: 'between', value: [1, 3] }
  ],
  label: [
    { field: 'label', cmp: '=', value: 'red' },
    { field: 'label', cmp: '!=', value: 'none' },
    { field: 'label', cmp: 'in', value: ['red', 'blue'] },
    { field: 'label', cmp: 'is_null', value: null }
  ],
  flag: [
    { field: 'flag', cmp: '=', value: 'pick' },
    { field: 'flag', cmp: '!=', value: 'reject' },
    { field: 'flag', cmp: '=', value: 'none' }
  ],
  favorite: [{ field: 'favorite', cmp: '=', value: true }],
  hidden: [{ field: 'hidden', cmp: '=', value: false }],
  media_type: [
    { field: 'media_type', cmp: '=', value: 'raw' },
    { field: 'media_type', cmp: 'in', value: ['image', 'video'] }
  ],
  format: [
    { field: 'format', cmp: '=', value: '.JPG' },
    { field: 'format', cmp: 'in', value: ['cr3', 'nef'] }
  ],
  taken: [
    { field: 'taken', cmp: 'year', value: 2025 },
    { field: 'taken', cmp: 'month', value: '2025-5' },
    { field: 'taken', cmp: 'day', value: '2025-05-03' },
    { field: 'taken', cmp: 'between', value: [Date.UTC(2025, 0, 1), Date.UTC(2025, 11, 31)] },
    { field: 'taken', cmp: 'within_days', value: 30 }
  ],
  imported: [{ field: 'imported', cmp: 'within_days', value: 7 }],
  viewed: [{ field: 'viewed', cmp: 'not_null', value: null }],
  camera: [{ field: 'camera', cmp: 'contains', value: 'X-T5' }],
  lens: [{ field: 'lens', cmp: 'starts', value: 'XF' }],
  iso: [{ field: 'iso', cmp: '>', value: 3200 }],
  focal: [{ field: 'focal', cmp: '<=', value: 50 }],
  aperture: [{ field: 'aperture', cmp: '<', value: 2.8 }],
  exposure: [{ field: 'exposure', cmp: '>=', value: 1 }],
  tag: [
    { field: 'tag', cmp: 'has', value: ['vacation', 'Places/Italy', 3] },
    { field: 'tag', cmp: 'has_exact', value: [1] },
    { field: 'tag', cmp: 'not_has', value: 'work' }
  ],
  person: [
    { field: 'person', cmp: 'has', value: 'Alice' },
    { field: 'person', cmp: 'not_has', value: [1] }
  ],
  album: [
    { field: 'album', cmp: 'in', value: [1, 'Trip'] },
    { field: 'album', cmp: 'not_in', value: [1] }
  ],
  folder: [
    { field: 'folder', cmp: 'in', value: 1 },
    { field: 'folder', cmp: 'has_exact', value: 1 }
  ],
  root: [{ field: 'root', cmp: '=', value: 1 }],
  has_gps: [{ field: 'has_gps', cmp: '=', value: true }],
  has_faces: [
    { field: 'has_faces', cmp: '=', value: true },
    { field: 'has_faces', cmp: '=', value: false }
  ],
  face_count: [{ field: 'face_count', cmp: '>', value: 2 }],
  unnamed_faces: [{ field: 'unnamed_faces', cmp: '=', value: true }],
  country: [
    { field: 'country', cmp: '=', value: 'IT' },
    { field: 'country', cmp: 'contains', value: 'Italy' },
    { field: 'country', cmp: '!=', value: 'Japan' }
  ],
  admin1: [{ field: 'admin1', cmp: 'contains', value: 'Lazio' }],
  city: [{ field: 'city', cmp: '=', value: 'Rome' }],
  bbox: [
    { field: 'bbox', cmp: 'in', value: [40, 10, 45, 15] },
    { field: 'bbox', cmp: 'in', value: [30, 170, 40, -170] }
  ],
  event: [{ field: 'event', cmp: '=', value: 1 }],
  text: [
    { field: 'text', cmp: 'has', value: 'beach sunset' },
    { field: 'text', cmp: 'not_has', value: 'work' }
  ],
  filename: [{ field: 'filename', cmp: 'contains', value: 'IMG_' }],
  size: [{ field: 'size', cmp: '>', value: 10 * 1024 * 1024 }],
  width: [{ field: 'width', cmp: '>=', value: 4000 }],
  height: [{ field: 'height', cmp: '<', value: 1000 }],
  megapixels: [{ field: 'megapixels', cmp: '>', value: 20 }],
  blur: [{ field: 'blur', cmp: '<', value: 40 }],
  direction: [
    { field: 'direction', cmp: 'between', value: [330, 30] },
    { field: 'direction', cmp: '>=', value: 90 },
    { field: 'direction', cmp: 'is_null', value: null }
  ],
  exposure_quality: [
    { field: 'exposure_quality', cmp: '=', value: 'under' },
    { field: 'exposure_quality', cmp: '=', value: 'ok' },
    { field: 'exposure_quality', cmp: '!=', value: 'over' }
  ],
  duplicate: [
    { field: 'duplicate', cmp: '=', value: 'any' },
    { field: 'duplicate', cmp: '=', value: 'none' },
    { field: 'duplicate', cmp: '=', value: 'near' }
  ],
  ai_label: [
    { field: 'ai_label', cmp: '=', value: 'dog' },
    { field: 'ai_label', cmp: '=', value: ['dog', 0.8] }
  ],
  has_text: [
    { field: 'has_text', cmp: '=', value: true },
    { field: 'has_text', cmp: '=', value: false }
  ],
  custom_label: [
    { field: 'custom_label', cmp: 'has', value: ['Client A', 2] },
    { field: 'custom_label', cmp: 'not_has', value: ['client a'] },
    { field: 'custom_label', cmp: 'not_null', value: null }
  ],
  missing: [{ field: 'missing', cmp: '=', value: true }],
  event_type: [
    { field: 'event_type', cmp: '=', value: 'concert' },
    { field: 'event_type', cmp: 'in', value: ['theatre', 'festival'] },
    { field: 'event_type', cmp: '!=', value: 'sport' },
    { field: 'event_type', cmp: 'is_null', value: null }
  ],
  event_name: [
    { field: 'event_name', cmp: '=', value: 'Şebnem Ferah' },
    { field: 'event_name', cmp: 'contains', value: 'sebnem' },
    { field: 'event_name', cmp: 'starts', value: 'SEB' },
    { field: 'event_name', cmp: '!=', value: 'x' },
    { field: 'event_name', cmp: 'not_null', value: null }
  ],
  event_cast: [
    { field: 'event_cast', cmp: 'has', value: ['Şebnem Ferah', 'Kim'] },
    { field: 'event_cast', cmp: 'contains', value: 'ferah' },
    { field: 'event_cast', cmp: 'not_has', value: 'Kim' },
    { field: 'event_cast', cmp: 'is_null', value: null }
  ],
  event_venue: [
    { field: 'event_venue', cmp: 'contains', value: 'KUCUK CIFTLIK' },
    { field: 'event_venue', cmp: '=', value: 'Küçük Çiftlik Park' },
    { field: 'event_venue', cmp: 'is_null', value: null }
  ],
  event_city: [
    { field: 'event_city', cmp: '=', value: 'istanbul' },
    { field: 'event_city', cmp: 'contains', value: 'stan' }
  ],
  event_date: [
    { field: 'event_date', cmp: 'day', value: '2026-11-17' },
    { field: 'event_date', cmp: '=', value: '2026-11-17' },
    { field: 'event_date', cmp: 'month', value: '2026-11' },
    { field: 'event_date', cmp: 'year', value: 2026 },
    { field: 'event_date', cmp: 'between', value: [Date.UTC(2026, 10, 1), Date.UTC(2026, 10, 30, 23, 59)] },
    { field: 'event_date', cmp: 'within_days', value: 30 },
    { field: 'event_date', cmp: '>=', value: '2026-01-01' },
    { field: 'event_date', cmp: '!=', value: '2026-11-17' },
    { field: 'event_date', cmp: 'is_null', value: null }
  ],
  ids: [{ field: 'ids', cmp: 'in', value: [1, 2, 3] }]
}

function count(rule: RuleNode): number {
  const c = compileRule(rule)
  return (db.prepare(`SELECT count(*) AS n FROM photos p WHERE ${c.sql}`).get(...c.params) as { n: number }).n
}

beforeAll(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  for (const f of ['0001_init.sql', '0005_organize.sql', '0010_metadata_safety.sql', '0014_ai_quality.sql', '0017_event_details.sql'])
    db.exec(readFileSync(join(APP, 'migrations', f), 'utf8'))
  const now = Date.now()
  db.exec(`
    INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/lib', 'lib', 0);
    INSERT INTO folders(id, root_id, parent_id, rel_path, name) VALUES (1, 1, NULL, '', 'lib'), (2, 1, 1, 'trip', 'trip'), (3, 1, 2, 'trip/day1', 'day1'), (4, 1, 1, 'tripod', 'tripod');
    INSERT INTO photos(id, uuid, media_type, format, taken_local, imported_at, updated_at, rating, color_label, flag, has_gps, width, height)
      VALUES (1, 'a', 'image', 'jpg', ${Date.UTC(2025, 4, 3, 10)}, ${now}, 0, 5, 'red', 'pick', 1, 6000, 4000),
             (2, 'b', 'raw', 'cr3', ${Date.UTC(2024, 9, 1)}, ${now}, 0, 2, NULL, NULL, 0, 800, 600),
             (3, 'c', 'image', 'jpg', ${Date.UTC(2025, 4, 4)}, ${now}, 0, 0, NULL, 'reject', 1, 1000, 1000);
    INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id)
      VALUES (2, 1, 'primary', 'IMG_1.jpg', 'img_1.jpg', 'jpg', 12000000, 0, 0), (3, 2, 'primary', 'IMG_2.CR3', 'img_2.cr3', 'cr3', 30000000, 0, 0),
             (4, 3, 'primary', 'x.jpg', 'x.jpg', 'jpg', 100, 0, 0);
    INSERT INTO photo_location(photo_id, lat, lon, source, country_cc, admin1, city) VALUES (1, 41.9, 12.5, 'exif', 'IT', 'Lazio', 'Rome'), (3, 35.6, 139.7, 'exif', 'JP', 'Tokyo', 'Tokyo');
    INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (1, 41.9, 41.9, 12.5, 12.5), (3, 35.6, 35.6, 139.7, 139.7);
    INSERT INTO albums(id, uuid, kind, name, created_at, updated_at) VALUES (1, 'al', 'album', 'Trip', 0, 0);
    INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (1, 2, 1, 0);
    INSERT INTO people(id, uuid, name, name_fold, created_at, updated_at) VALUES (1, 'pa', 'Alice', 'alice', 0, 0);
    INSERT INTO photo_people(photo_id, person_id) VALUES (3, 1);
    INSERT INTO tags(id, uuid, parent_id, name, name_fold, path, created_at) VALUES (100, 't1', NULL, 'Ägypten', 'ägypten', 'Ägypten', 0), (101, 't2', 100, 'Kairo', 'kairo', 'Ägypten|Kairo', 0);
    INSERT INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (100, 100, 0), (101, 101, 0), (100, 101, 1);
    UPDATE tags SET synonyms = '["Egypt"]' WHERE id = 100;
    INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (1, 101, 'accepted', 'user', 0), (2, 100, 'suggested', 'ai_local', 0);
  `)
})

describe('rules compiler', () => {
  it('compiles every RULE_FIELD into SQL that executes', () => {
    for (const field of RULE_FIELDS) {
      const leaves = SAMPLES[field]
      expect(leaves.length, field).toBeGreaterThan(0)
      for (const l of leaves) {
        const c = compileRule(l)
        expect(c.sql.includes('?') ? c.params.length : 0, `${field} ${l.cmp}`).toBe((c.sql.match(/\?/g) ?? []).length)
        expect(() => count(l), `${field} ${l.cmp}`).not.toThrow()
      }
    }
    // Groups, negation, empty groups.
    expect(() => count({ op: 'or', rules: Object.values(SAMPLES).flat() })).not.toThrow()
    expect(count({ op: 'and', rules: [] })).toBe(3)
    expect(count({ op: 'or', rules: [] })).toBe(0)
    expect(count({ op: 'not', rule: { field: 'rating', cmp: '>=', value: 4 } })).toBe(2)
  })

  it('every built-in collection executes', () => {
    for (const k of BUILTIN_KEYS) {
      const r = builtinRule(k)
      if (r) expect(() => count(r), k).not.toThrow()
    }
    expect(count(builtinRule('unrated')!)).toBe(0) // the unrated photo is rejected
    expect(count(builtinRule('picks')!)).toBe(1)
  })

  it('evaluates semantics on sample data', () => {
    expect(count({ field: 'rating', cmp: '>=', value: 4 })).toBe(1)
    expect(count({ field: 'label', cmp: '!=', value: 'none' })).toBe(1)
    expect(count({ field: 'label', cmp: 'not_null', value: null })).toBe(1)
    expect(count({ field: 'flag', cmp: '=', value: 'none' })).toBe(1)
    expect(count({ field: 'flag', cmp: '!=', value: 'none' })).toBe(2)
    expect(count({ field: 'taken', cmp: 'month', value: '2025-5' })).toBe(2)
    expect(count({ field: 'format', cmp: '=', value: '.CR3' })).toBe(1)
    // Folder recursion: 'trip' includes 'trip/day1' but not the sibling 'tripod'.
    expect(count({ field: 'folder', cmp: 'in', value: 2 })).toBe(2)
    expect(count({ field: 'folder', cmp: 'has_exact', value: 2 })).toBe(1)
    expect(count({ field: 'size', cmp: '>', value: 10 * 1024 * 1024 })).toBe(2)
    expect(count({ field: 'megapixels', cmp: '>', value: 20 })).toBe(1)
    expect(count({ field: 'person', cmp: 'has', value: 'alice' })).toBe(1)
    expect(count({ field: 'album', cmp: 'in', value: ['trip'] })).toBe(1)
    expect(count({ field: 'bbox', cmp: 'in', value: [40, 10, 45, 15] })).toBe(1)
    // Country by code and by English name (ICU), city text.
    expect(count({ field: 'country', cmp: '=', value: 'it' })).toBe(1)
    expect(count({ field: 'country', cmp: 'contains', value: 'Japan' })).toBe(1)
    expect(count({ field: 'country', cmp: '=', value: 'Italy' })).toBe(1)
    expect(count({ field: 'country', cmp: '!=', value: 'Italy' })).toBe(2)
    // Tags: hierarchy (ancestor includes descendants), non-ASCII path folding, synonyms, suggestions ignored.
    expect(count({ field: 'tag', cmp: 'has', value: 'ägypten' })).toBe(1)
    expect(count({ field: 'tag', cmp: 'has', value: 'ÄGYPTEN/KAIRO' })).toBe(1)
    expect(count({ field: 'tag', cmp: 'has', value: 'Egypt' })).toBe(1)
    expect(count({ field: 'tag', cmp: 'has_exact', value: [100] })).toBe(0)
    expect(count({ field: 'tag', cmp: 'not_has', value: [100] })).toBe(2)
    // Exposure quality (AI-03): severities ≥ 0.5 flag; unmeasured photos match neither = 'ok' nor = 'under'.
    db.exec(`UPDATE photos SET exposure_under = 0.9, exposure_over = 0 WHERE id = 1; UPDATE photos SET exposure_under = 0.1, exposure_over = 0.2 WHERE id = 2`)
    expect(count({ field: 'exposure_quality', cmp: '=', value: 'under' })).toBe(1)
    expect(count({ field: 'exposure_quality', cmp: '=', value: 'ok' })).toBe(1)
    expect(count({ field: 'exposure_quality', cmp: '!=', value: 'under' })).toBe(2)
    expect(count(and(...parseSearch('is:underexposed').rules))).toBe(1)
    expect(count(and(...parseSearch('is:overexposed').rules))).toBe(0)
    // Recognised text (AI-06): dismissed OCR rows and captions do not count.
    db.exec(`INSERT INTO ai_descriptions(photo_id, kind, text, origin, model_id, status, created_at) VALUES
      (1, 'ocr_text', 'EXIT 7', 'local', 'florence2-base-ft', 'suggested', 0), (2, 'ocr_text', 'junk', 'local', 'florence2-base-ft', 'rejected', 0),
      (3, 'detailed', 'A sign.', 'local', 'florence2-base-ft', 'suggested', 0)`)
    expect(count(and(...parseSearch('has:text').rules))).toBe(1)
    expect(count(and(...parseSearch('no:text').rules))).toBe(2)
  })

  it('maps country names in every UI language to ISO codes (case-insensitive) with a text fallback', () => {
    expect(count({ field: 'country', cmp: '=', value: 'italy' })).toBe(1)
    expect(count({ field: 'country', cmp: '=', value: 'ITALY' })).toBe(1)
    expect(count({ field: 'country', cmp: 'starts', value: 'Japa' })).toBe(1) // ≤ 3 characters are treated as ISO codes
    expect(count({ field: 'country', cmp: 'contains', value: 'taly' })).toBe(1)
    // Search syntax routes long values through the same path.
    expect(count(and(...parseSearch('country:Italy').rules))).toBe(1)
    expect(count(and(...parseSearch('country:"Japan"').rules))).toBe(1)
    // Turkish names match too, whatever the UI language (dotted İ and dotless ı fold to i).
    expect(count(and(...parseSearch('country:İtalya').rules))).toBe(1)
    expect(count({ field: 'country', cmp: '=', value: 'italya' })).toBe(1)
    expect(count({ field: 'country', cmp: 'contains', value: 'Japonya' })).toBe(1)
    // No ISO name matches → previous behaviour (text match on the stored code / IPTC country); still valid SQL.
    const none = compileRule({ field: 'country', cmp: 'contains', value: 'Atlantis' })
    expect(none.params).toContain('%Atlantis%')
    expect(count({ field: 'country', cmp: 'contains', value: 'Atlantis' })).toBe(0)
    expect(count({ field: 'country', cmp: '!=', value: 'Atlantis' })).toBe(3)
  })
})

describe('search syntax', () => {
  it('parses the documented example into the expected AST', () => {
    const r = parseSearch('rating:>=4 tag:vacation person:"Alice" year:2025 -tag:work')
    expect(r.rules).toEqual([
      { field: 'rating', cmp: '>=', value: 4 },
      { field: 'tag', cmp: 'has', value: 'vacation' },
      { field: 'person', cmp: 'has', value: 'Alice' },
      { field: 'taken', cmp: 'year', value: 2025 },
      { field: 'tag', cmp: 'not_has', value: 'work' }
    ])
    expect(r.text).toBe('')
    expect(r.chips.map((c) => c.negated)).toEqual([false, false, false, false, true])
    expect(() => count(and(...r.rules))).not.toThrow()
  })

  it('handles the other keys, free text and negation', () => {
    const r = parseSearch(
      'beach "golden hour" camera:"X-T5" iso:>3200 f:<2.8 mm:50mm type:raw ext:.CR3 label:red is:fav has:gps no:faces month:2024-07 date:2024-07-01..2024-07-14 size:>10mb mp:>20 album:"Trip" album:3 place:Italy -sunset bogus:key'
    )
    expect(r.text).toBe('beach golden hour bogus:key')
    expect(r.rules).toContainEqual({ field: 'camera', cmp: 'contains', value: 'X-T5' })
    expect(r.rules).toContainEqual({ field: 'iso', cmp: '>', value: 3200 })
    expect(r.rules).toContainEqual({ field: 'aperture', cmp: '<', value: 2.8 })
    expect(r.rules).toContainEqual({ field: 'focal', cmp: '=', value: 50 })
    expect(r.rules).toContainEqual({ field: 'media_type', cmp: '=', value: 'raw' })
    expect(r.rules).toContainEqual({ field: 'format', cmp: '=', value: 'cr3' })
    expect(r.rules).toContainEqual({ field: 'size', cmp: '>', value: 10 * 1024 * 1024 })
    expect(r.rules).toContainEqual({ field: 'album', cmp: 'in', value: ['Trip'] })
    expect(r.rules).toContainEqual({ field: 'album', cmp: 'in', value: [3] })
    expect(r.rules).toContainEqual({ field: 'taken', cmp: 'between', value: [Date.UTC(2024, 6, 1), Date.UTC(2024, 6, 15) - 1] })
    expect(r.rules).toContainEqual({ field: 'text', cmp: 'not_has', value: 'sunset' })
    expect(() => count(and(...r.rules))).not.toThrow()
    expect(count(and(...parseSearch('rating:>=4 place:Italy').rules))).toBe(1)
    expect(parseSearch('has:text').rules).toEqual([{ field: 'has_text', cmp: '=', value: true }])
    expect(parseSearch('no:text').rules).toEqual([{ field: 'has_text', cmp: '=', value: false }])
  })

  it('combines people with OR (keyword and comma list), AND and NOT', () => {
    db.exec(`
      INSERT INTO people(id, uuid, name, name_fold, created_at, updated_at) VALUES (2, 'pb', 'Bob', 'bob', 0, 0), (3, 'pc', 'Lee, Ann', 'lee, ann', 0, 0);
      INSERT INTO photo_people(photo_id, person_id) VALUES (1, 2), (3, 2), (2, 3);
    `)
    const n = (q: string) => count(and(...parseSearch(q).rules))
    const or = parseSearch('person:Alice OR person:Bob')
    expect(or.rules).toEqual([{ field: 'person', cmp: 'has', value: ['Alice', 'Bob'] }])
    expect(or.text).toBe('')
    expect(or.chips).toEqual([{ token: 'person:Alice OR person:Bob', label: '👤 Alice or 👤 Bob', negated: false }])
    expect(parseSearch('person:Alice,Bob').rules).toEqual(or.rules)
    expect(parseSearch('person:"Lee, Ann",Bob').rules).toEqual([{ field: 'person', cmp: 'has', value: ['Lee, Ann', 'Bob'] }])
    expect(n('person:Alice OR person:Bob')).toBe(2)
    expect(n('person:Alice,Bob')).toBe(2)
    expect(n('person:"Lee, Ann",Alice')).toBe(2)
    expect(n('person:Alice OR person:Bob OR person:"Lee, Ann"')).toBe(3)
    // AND (implicit or explicit) and NOT keep their meaning; OR binds the neighbouring tokens only.
    expect(n('person:Alice person:Bob')).toBe(1)
    expect(n('person:Alice AND person:Bob')).toBe(1)
    expect(n('person:Bob NOT person:Alice')).toBe(1)
    expect(n('person:Bob -person:Alice')).toBe(1)
    expect(n('-person:Alice,Bob')).toBe(1) // neither Alice nor Bob
    expect(n('rating:>=4 person:Alice OR person:"Lee, Ann"')).toBe(0)
    expect(n('person:Alice OR rating:>=4')).toBe(2)
    // Dangling / free-text operators stay text.
    expect(parseSearch('beach OR sunset').text).toBe('beach OR sunset')
    expect(parseSearch('person:Alice OR').text).toBe('OR')
  })
})

describe('event details rules (Shows)', () => {
  beforeAll(() => {
    const d = db.prepare(
      `INSERT INTO photo_event_details(photo_id, event_type, event_name, event_date, event_venue, event_city, event_country, name_fold, venue_fold, city_fold, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,0)`
    )
    const c = db.prepare('INSERT INTO photo_event_cast(photo_id, position, name, name_fold) VALUES (?,?,?,?)')
    const add = (id: number, type: string | null, name: string, date: string | null, venue: string | null, city: string | null, cast: string[]) => {
      d.run(id, type, name, date, venue, city, 'TR', foldText(name), venue && foldText(venue), city && foldText(city))
      cast.forEach((n, i) => c.run(id, i, n, foldText(n)))
    }
    add(1, 'concert', 'Şebnem Ferah', '2026-11-17', 'Küçük Çiftlik Park', 'İSTANBUL', ['Şebnem Ferah', 'Işık Kaya'])
    add(2, 'theatre', 'Hamlet', null, null, 'Ankara', ['Haluk Bilginer'])
  })
  const n = (q: string) => count(and(...parseSearch(q).rules))

  it('folds Turkish letters and diacritics in tokens and rules', () => {
    expect(foldText('KÜÇÜK ÇİFTLİK Park')).toBe('kucuk ciftlik park')
    expect(foldText('Işık  İSTANBUL')).toBe('isik istanbul')
    expect(n('show:sebnem')).toBe(1)
    expect(n('show:ŞEBNEM')).toBe(1)
    expect(n('venue:"KUCUK CIFTLIK"')).toBe(1)
    expect(n('cast:isik')).toBe(1)
    expect(n('cast:haluk,ferah')).toBe(2)
    expect(n('-show:hamlet')).toBe(2)
    expect(count({ field: 'event_city', cmp: '=', value: 'istanbul' })).toBe(1)
    expect(count({ field: 'event_cast', cmp: 'has', value: ['ŞEBNEM FERAH'] })).toBe(1)
    expect(count({ field: 'event_cast', cmp: 'not_has', value: ['Haluk Bilginer'] })).toBe(2)
    expect(count({ field: 'event_type', cmp: '=', value: 'theatre' })).toBe(1)
    expect(count({ field: 'event_type', cmp: 'is_null', value: null })).toBe(1)
  })

  it('compares event dates as calendar days', () => {
    expect(count({ field: 'event_date', cmp: 'day', value: '2026-11-17' })).toBe(1)
    expect(count({ field: 'event_date', cmp: 'month', value: '2026-11' })).toBe(1)
    expect(count({ field: 'event_date', cmp: 'year', value: 2025 })).toBe(0)
    expect(count({ field: 'event_date', cmp: 'between', value: [Date.UTC(2026, 10, 17), Date.UTC(2026, 10, 17, 23, 59)] })).toBe(1)
    expect(count({ field: 'event_date', cmp: 'is_null', value: null })).toBe(2)
    expect(count({ field: 'event_date', cmp: '!=', value: '2026-11-17' })).toBe(2)
  })

  it('a Shows entry selects its name + date + venue', () => {
    expect(count(showRule({ name: 'şebnem ferah', date: '2026-11-17', venue: 'Küçük Çiftlik Park' }))).toBe(1)
    expect(count(showRule({ name: 'Şebnem Ferah', date: '2026-11-18', venue: 'Küçük Çiftlik Park' }))).toBe(0)
    expect(count(showRule({ name: 'Hamlet', date: null, venue: null }))).toBe(1)
  })
})
