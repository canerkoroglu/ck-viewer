import type { Database as DB } from 'better-sqlite3'
import type { ColorLabel } from '@shared/types'
import { composeOrientation } from '@shared/rotation'
import type { FieldDiff, ImportPreviewDTO } from '@shared/contract/importers'
import { absPath } from '../photos'
import { t } from '@shared/i18n'
import { fold } from '../util'
import { pathKey, type SourceCatalog, type SourceImage } from './model'

/** Library-side state of a photo, used for matching and for diffing what an import would change. */
export interface CatalogPhoto {
  id: number
  rating: number
  label: ColorLabel | null
  flag: 'pick' | 'reject' | null
  title: string | null
  caption: string | null
  orientation: number | null
  width: number | null
  height: number | null
  taken: number | null
  size: number
  favorite: boolean
  hidden: boolean
  hasGps: boolean
}

export interface PlanItem {
  src: SourceImage
  photo: CatalogPhoto
}

export interface ImportPlan {
  catalog: SourceCatalog
  items: PlanItem[]
  preview: Omit<ImportPreviewDTO, 'runId'>
}

const UNMATCHED_CAP = 5000
/** Capture-time tolerance for name-based matching (LR keeps fractional seconds, EXIF does not). */
const TAKEN_TOLERANCE_MS = 1500

interface IndexRow {
  id: number
  rating: number
  color_label: ColorLabel | null
  flag: 'pick' | 'reject' | null
  title: string | null
  caption: string | null
  orientation: number | null
  rotation: number
  width: number | null
  height: number | null
  taken_local: number | null
  favorite: number
  hidden: number
  has_gps: number
  size: number
  name: string
  root_path: string
  rel_path: string
}

function loadIndex(db: DB): { byPath: Map<string, CatalogPhoto>; byName: Map<string, CatalogPhoto[]> } {
  const rows = db
    .prepare<unknown[], IndexRow>(
      `SELECT p.id, p.rating, p.color_label, p.flag, p.title, p.caption, p.orientation, p.rotation, p.width, p.height, p.taken_local,
              p.favorite, p.hidden, p.has_gps, f.size, f.name, r.current_path AS root_path, d.rel_path
       FROM files f
       JOIN photos p ON p.id = f.photo_id
       JOIN folders d ON d.id = f.folder_id
       JOIN roots r ON r.id = d.root_id
       WHERE f.role = 'primary' AND f.status <> 'trashed' AND r.status <> 'removed'`
    )
    .all()
  const byPath = new Map<string, CatalogPhoto>()
  const byName = new Map<string, CatalogPhoto[]>()
  for (const r of rows) {
    const photo: CatalogPhoto = {
      id: r.id,
      rating: r.rating,
      label: r.color_label,
      flag: r.flag,
      title: r.title,
      caption: r.caption,
      // Display orientation of CK's pixels (file orientation + Photo › Rotate): face boxes are compared in it.
      orientation: composeOrientation(r.orientation, r.rotation),
      width: r.width,
      height: r.height,
      taken: r.taken_local,
      size: r.size,
      favorite: !!r.favorite,
      hidden: !!r.hidden,
      hasGps: !!r.has_gps
    }
    byPath.set(pathKey(absPath(r.root_path, r.rel_path, r.name)), photo)
    const k = fold(r.name)
    const list = byName.get(k)
    if (list) list.push(photo)
    else byName.set(k, [photo])
  }
  return { byPath, byName }
}

/**
 * Fallback when the library moved: same file name, and no contradicting size / capture time / dimensions.
 * Accepts a candidate only when it is the single survivor and either some evidence agrees or the name is unique.
 */
function matchByName(src: SourceImage, candidates: CatalogPhoto[] | undefined, used: Set<number>): CatalogPhoto | null {
  if (!candidates?.length) return null
  const free = candidates.filter((c) => !used.has(c.id))
  const survivors: { c: CatalogPhoto; evidence: number }[] = []
  for (const c of free) {
    let evidence = 0
    if (src.size !== null && c.size) {
      if (src.size !== c.size) continue
      evidence++
    }
    if (src.taken !== null && c.taken !== null) {
      if (Math.abs(src.taken - c.taken) > TAKEN_TOLERANCE_MS) continue
      evidence++
    }
    if (src.dims && c.width && c.height) {
      const [a, b] = src.dims
      if (!((a === c.width && b === c.height) || (a === c.height && b === c.width))) continue
      evidence++
    }
    survivors.push({ c, evidence })
  }
  if (survivors.length !== 1) return null
  return survivors[0].evidence > 0 || candidates.length === 1 ? survivors[0].c : null
}

function diff<T>(src: T | null, cur: T | null, empty: (v: T | null) => boolean, d: FieldDiff): void {
  if (src === null || src === cur) return
  if (empty(cur)) d.fill++
  else d.conflict++
}

export function buildPlan(catalog: SourceCatalog, db: DB): ImportPlan {
  const { byPath, byName } = loadIndex(db)
  const used = new Set<number>()
  const items: PlanItem[] = []
  const pending: SourceImage[] = []
  let matchedByPath = 0
  for (const src of catalog.images) {
    const photo = byPath.get(pathKey(src.path))
    if (photo && !used.has(photo.id)) {
      used.add(photo.id)
      items.push({ src, photo })
      matchedByPath++
    } else pending.push(src)
  }
  const unmatched: string[] = []
  const notDownloaded: string[] = []
  for (const src of pending) {
    const photo = matchByName(src, byName.get(fold(src.name)), used)
    if (photo) {
      used.add(photo.id)
      items.push({ src, photo })
    } else if (src.missingOriginal) notDownloaded.push(src.displayName ?? src.name)
    else unmatched.push(src.path)
  }

  const ratings: FieldDiff = { fill: 0, conflict: 0 }
  const labels: FieldDiff = { fill: 0, conflict: 0 }
  const flags: FieldDiff = { fill: 0, conflict: 0 }
  const text: FieldDiff = { fill: 0, conflict: 0 }
  const keywordIds = new Set<number>()
  const people = new Set<string>()
  const unmappedLabels: Record<string, number> = {}
  let keywordAssignments = 0
  let faces = 0
  let favorites = 0
  let hidden = 0
  let locations = 0
  for (const { src, photo } of items) {
    if (src.favorite && !photo.favorite) favorites++
    if (src.hidden && !photo.hidden) hidden++
    if (src.location && !photo.hasGps) locations++
    diff(src.rating, photo.rating, (v) => !v, ratings)
    diff(src.label, photo.label, (v) => v === null, labels)
    diff(src.flag, photo.flag, (v) => v === null, flags)
    diff(src.title, photo.title, (v) => !v, text)
    diff(src.caption, photo.caption, (v) => !v, text)
    if (src.unmappedLabel) unmappedLabels[src.unmappedLabel] = (unmappedLabels[src.unmappedLabel] ?? 0) + 1
    for (const k of src.keywords) keywordIds.add(k)
    keywordAssignments += src.keywords.length
    faces += src.faces.length
    for (const f of src.faces) people.add(fold(f.name))
  }
  const matchedSrc = new Set(items.map((i) => i.src.id))
  let collections = 0
  let collectionItems = 0
  for (const c of catalog.collections) {
    if (c.kind !== 'album') continue
    const n = c.images.filter((id) => matchedSrc.has(id)).length
    if (!n) continue
    collections++
    collectionItems += n
  }
  return {
    catalog,
    items,
    preview: {
      kind: catalog.kind,
      sourcePath: catalog.path,
      images: catalog.images.length,
      matched: items.length,
      matchedByPath,
      matchedByName: items.length - matchedByPath,
      unmatched: unmatched.length,
      unmatchedPaths: unmatched.slice(0, UNMATCHED_CAP),
      unmatchedTruncated: unmatched.length > UNMATCHED_CAP,
      keywords: keywordIds.size,
      keywordAssignments,
      collections,
      collectionItems,
      faces,
      people: people.size,
      ratings,
      labels,
      flags,
      text,
      unmappedLabels,
      notes: notDownloaded.length ? [...catalog.notes, t('core.importers.notes.notDownloaded', { count: notDownloaded.length })] : catalog.notes,
      ...(catalog.kind === 'applephotos'
        ? {
            favorites,
            hidden,
            locations,
            notDownloaded: notDownloaded.length,
            notDownloadedNames: notDownloaded.slice(0, UNMATCHED_CAP)
          }
        : {})
    }
  }
}
