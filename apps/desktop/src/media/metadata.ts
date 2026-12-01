import { ExifTool } from 'exiftool-vendored'
import type { Tags, WriteTags } from 'exiftool-vendored'
import { cpus } from 'node:os'
import { z } from 'zod'
import { log } from '../node/log'
import { ownedFromTags, type OwnedTags } from '@shared/xmp-owned'

/** A face region imported from XMP (MWG, Microsoft Photo, ACDSee). Coordinates are top-left based, normalised 0–1. */
export interface ImportedRegion {
  name: string | null
  x: number
  y: number
  w: number
  h: number
  source: 'mwg' | 'mp' | 'acdsee'
  /** Dimensions the region claims to be relative to (MWG AppliedToDimensions), if present. */
  appliedW: number | null
  appliedH: number | null
}

export interface MetadataRecord {
  width: number | null
  height: number | null
  /** EXIF orientation of the file itself (what the decoders apply); a sidecar's tiff:Orientation is `xmpOrientation`. */
  orientation: number | null
  /** tiff:Orientation from the XMP sidecar (e.g. a rotation made in Lightroom or CK); null without one. */
  xmpOrientation: number | null
  durationMs: number | null
  takenLocal: number | null
  takenOffsetMin: number | null
  takenSource: 'exif' | 'xmp' | 'video' | 'filename' | 'mtime' | null
  make: string | null
  model: string | null
  lens: string | null
  serial: string | null
  exposure: number | null
  fNumber: number | null
  iso: number | null
  focal: number | null
  focal35: number | null
  flash: number | null
  bias: number | null
  metering: string | null
  whiteBalance: string | null
  colorSpace: string | null
  icc: string | null
  bitDepth: number | null
  gps: { lat: number; lon: number; alt: number | null; dir: number | null } | null
  creator: string | null
  copyright: string | null
  headline: string | null
  title: string | null
  description: string | null
  iptcCity: string | null
  iptcState: string | null
  iptcCountry: string | null
  software: string | null
  /** XMP rating −1 (rejected) … 5 */
  rating: number | null
  label: string | null
  pick: number | null
  keywords: string[]
  /** Hierarchical keywords as 'A|B|C' (lr:HierarchicalSubject; digiKam TagsList converted). */
  hierarchical: string[]
  regions: ImportedRegion[]
  /** Flattened raw tags for the inspector (binary/huge values dropped). */
  raw: Record<string, unknown>
  /** Owned fields per source, before the sidecar-wins merge (META-02 conflicts, META-06 three-way merge). */
  owned: { embedded: OwnedTags; sidecar: OwnedTags | null }
  extractedWith: string
}

let et: ExifTool | null = null
export function exiftool(): ExifTool {
  if (!et) {
    et = new ExifTool({
      maxProcs: Math.max(2, Math.min(6, Math.ceil(cpus().length / 3))),
      taskTimeoutMillis: 30000,
      ignoreZeroZeroLatLon: true,
      // Struct support so RegionInfo arrives as objects.
      readArgs: ['-struct', '-api', 'largefilesupport=1']
    })
  }
  return et
}

export async function endExiftool(): Promise<void> {
  await et?.end()
  et = null
}

const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : null
  const s = String(v).trim()
  return s.length ? s : null
}
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const m = /^-?\d+(\.\d+)?(\/\d+)?/.exec(v.trim())
    if (!m) return null
    if (m[2]) {
      const [a, b] = m[0].split('/').map(Number)
      return b ? a / b : null
    }
    const n = Number(m[0])
    return Number.isFinite(n) ? n : null
  }
  return null
}
const arr = (v: unknown): string[] => (v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))

interface DateLike {
  year: number
  month: number
  day: number
  hour?: number
  minute?: number
  second?: number
  millisecond?: number
  tzoffsetMinutes?: number
}
const isDateLike = (v: unknown): v is DateLike =>
  !!v && typeof v === 'object' && 'year' in v && 'month' in v && typeof v.year === 'number' && typeof v.month === 'number'

/** Wall-clock time "as if UTC" (sortable local time), plus offset when known. */
function toLocal(v: unknown, utcSource = false): { local: number; offset: number | null } | null {
  if (!isDateLike(v) || v.year < 1800 || v.year > 2200) return null
  const local = Date.UTC(v.year, v.month - 1, v.day, v.hour ?? 0, v.minute ?? 0, v.second ?? 0, Math.floor(v.millisecond ?? 0))
  const offset = typeof v.tzoffsetMinutes === 'number' ? v.tzoffsetMinutes : null
  if (utcSource && offset !== null) return { local: local + offset * 60000, offset }
  return { local, offset }
}

function clean(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'SourceFile' || k === 'errors' || k === 'warnings') continue
    if (typeof v === 'string' && (v.length > 2000 || v.startsWith('(Binary data'))) continue
    if (v && typeof v === 'object' && !Array.isArray(v) && isDateLike(v)) {
      out[k] = String(v)
      continue
    }
    if (v && typeof v === 'object' && 'rawValue' in v) {
      out[k] = String(v.rawValue)
      continue
    }
    if (k.startsWith('Region')) {
      out[k] = '(regions)'
      continue
    }
    out[k] = v
  }
  return out
}

/** ExifTool usually returns struct numbers as numbers, sometimes as strings: both are accepted (as JS arithmetic did). */
const Coord = z.union([z.number(), z.string()]).transform(Number)
/** Centre-based normalised area (MWG Area, ACDSee ALGArea/DLYArea). */
const Area = z.object({ X: Coord, Y: Coord, W: Coord, H: Coord, Unit: z.unknown().optional() })
type Area = z.infer<typeof Area>
/** RegionInfo / RegionInfoMP / RegionInfoACDSee containers; malformed parts are dropped rather than failing the file. */
const Regions = z.object({
  AppliedToDimensions: z.object({ W: z.unknown(), H: z.unknown() }).partial().optional().catch(undefined),
  RegionList: z.array(z.unknown()).optional().catch(undefined),
  Regions: z.array(z.unknown()).optional().catch(undefined)
})
type Regions = z.infer<typeof Regions>
const MwgRegion = z.object({ Type: z.unknown().optional(), Name: z.unknown().optional(), Area })
const MpRegion = z.object({ Rectangle: z.unknown().optional(), PersonDisplayName: z.unknown().optional() })
const AcdRegion = z.object({ Name: z.unknown().optional(), ALGArea: Area.optional(), DLYArea: Area.optional() })

const clamp = (n: number) => Math.min(1, Math.max(0, n))

/** Top-left box from a centre-based area. */
function fromCentre(a: Area, name: unknown, source: 'mwg' | 'acdsee', c: Regions): ImportedRegion {
  return {
    name: str(name),
    x: clamp(a.X - a.W / 2),
    y: clamp(a.Y - a.H / 2),
    w: clamp(a.W),
    h: clamp(a.H),
    source,
    appliedW: num(c.AppliedToDimensions?.W),
    appliedH: num(c.AppliedToDimensions?.H)
  }
}

function regionsFrom(t: Record<string, unknown>): ImportedRegion[] {
  const out: ImportedRegion[] = []
  // MWG: Area X/Y is the region centre, normalised.
  const mwg = Regions.safeParse(t.RegionInfo)
  if (mwg.success)
    for (const item of mwg.data.RegionList ?? []) {
      const r = MwgRegion.safeParse(item)
      if (!r.success) continue
      const type = String(r.data.Type ?? 'Face')
      if (type && type.toLowerCase() !== 'face') continue
      if (r.data.Area.Unit && r.data.Area.Unit !== 'normalized') continue
      out.push(fromCentre(r.data.Area, r.data.Name, 'mwg', mwg.data))
    }
  // Microsoft Photo (Windows Live Photo Gallery): Rectangle "x, y, w, h" top-left normalised.
  const mp = Regions.safeParse(t.RegionInfoMP)
  if (mp.success)
    for (const item of mp.data.Regions ?? []) {
      const r = MpRegion.safeParse(item)
      if (!r.success) continue
      const rect = String(r.data.Rectangle ?? '')
        .split(',')
        .map((s) => Number(s.trim()))
      if (rect.length !== 4 || rect.some((n) => !Number.isFinite(n))) continue
      out.push({
        name: str(r.data.PersonDisplayName),
        x: clamp(rect[0]),
        y: clamp(rect[1]),
        w: clamp(rect[2]),
        h: clamp(rect[3]),
        source: 'mp',
        appliedW: null,
        appliedH: null
      })
    }
  // ACDSee: RegionInfoACDSee.RegionList[].ALGArea (centre-based like MWG) or DLYArea.
  const ac = Regions.safeParse(t.RegionInfoACDSee)
  if (ac.success)
    for (const item of ac.data.RegionList ?? []) {
      const r = AcdRegion.safeParse(item)
      const a = r.success ? (r.data.ALGArea ?? r.data.DLYArea) : undefined
      if (r.success && a) out.push(fromCentre(a, r.data.Name, 'acdsee', ac.data))
    }
  return out.filter((r) => r.w > 0.002 && r.h > 0.002)
}

/** Normalise ExifTool output into our record. Sidecar values win over embedded ones (META-02). */
export function normalise(embedded: Tags, sidecar: Tags | null, version: string): MetadataRecord {
  const t: Record<string, unknown> = { ...embedded, ...sidecar }
  const g = (k: string) => t[k]

  let taken: { local: number; offset: number | null } | null = null
  let takenSource: MetadataRecord['takenSource'] = null
  for (const k of ['DateTimeOriginal', 'SubSecDateTimeOriginal', 'CreateDate', 'DateCreated', 'DigitalCreationDateTime']) {
    taken = toLocal(g(k))
    if (taken) {
      takenSource = sidecar && k in sidecar ? 'xmp' : 'exif'
      break
    }
  }
  if (!taken) {
    // QuickTime dates are UTC by spec.
    for (const k of ['CreationDate', 'MediaCreateDate', 'TrackCreateDate']) {
      taken = toLocal(g(k), k !== 'CreationDate')
      if (taken) {
        takenSource = 'video'
        break
      }
    }
  }
  if (taken && taken.offset === null) {
    const off = str(g('OffsetTimeOriginal') ?? g('OffsetTime'))
    const m = off ? /^([+-])(\d{2}):?(\d{2})$/.exec(off) : null
    if (m) taken.offset = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  }

  const lat = num(g('GPSLatitude'))
  const lon = num(g('GPSLongitude'))
  const gps =
    lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)
      ? { lat, lon, alt: num(g('GPSAltitude')), dir: num(g('GPSImgDirection')) }
      : null

  const hierarchical = [
    ...arr(g('HierarchicalSubject')),
    ...arr(g('TagsList')).map((s) => s.replace(/\//g, '|')),
    ...arr(g('CatalogSets')).map((s) => s.replace(/\//g, '|'))
  ]
  const duration = num(g('Duration'))
  const ratingRaw = num(g('Rating'))
  // The decoders orient by the file's own tag; a sidecar orientation is adopted as a user rotation by Core.
  const orientation = num((embedded as Record<string, unknown>).Orientation)
  const xmpOrientation = sidecar ? num((sidecar as Record<string, unknown>).Orientation) : null
  let width = num(g('ImageWidth')) ?? num(g('ExifImageWidth'))
  let height = num(g('ImageHeight')) ?? num(g('ExifImageHeight'))
  // Store oriented (display) dimensions.
  if (orientation && orientation >= 5 && width && height) [width, height] = [height, width]
  const rotation = num(g('Rotation'))
  if (duration !== null && (rotation === 90 || rotation === 270) && width && height) [width, height] = [height, width]

  return {
    width,
    height,
    orientation,
    xmpOrientation,
    durationMs: duration !== null ? Math.round(duration * 1000) : null,
    takenLocal: taken?.local ?? null,
    takenOffsetMin: taken?.offset ?? null,
    takenSource,
    make: str(g('Make')),
    model: str(g('Model')),
    lens: str(g('LensModel') ?? g('LensID') ?? g('Lens')),
    serial: str(g('SerialNumber')),
    exposure: num(g('ExposureTime')),
    fNumber: num(g('FNumber') ?? g('Aperture')),
    iso: num(g('ISO')),
    focal: num(g('FocalLength')),
    focal35: num(g('FocalLengthIn35mmFormat')),
    flash:
      typeof g('Flash') === 'string'
        ? String(g('Flash')).toLowerCase().includes('fired') && !String(g('Flash')).toLowerCase().includes('not')
          ? 1
          : 0
        : num(g('Flash')),
    bias: num(g('ExposureCompensation')),
    metering: str(g('MeteringMode')),
    whiteBalance: str(g('WhiteBalance')),
    colorSpace: str(g('ColorSpace')),
    icc: str(g('ProfileDescription')),
    bitDepth: num(g('BitsPerSample')),
    gps,
    creator: str(g('Creator') ?? g('Artist') ?? g('By-line')),
    copyright: str(g('Rights') ?? g('Copyright') ?? g('CopyrightNotice')),
    headline: str(g('Headline')),
    title: str(g('Title') ?? g('ObjectName')),
    description: str(g('Description') ?? g('ImageDescription') ?? g('Caption-Abstract') ?? g('UserComment')),
    iptcCity: str(g('City')),
    iptcState: str(g('State') ?? g('Province-State')),
    iptcCountry: str(g('Country') ?? g('Country-PrimaryLocationName')),
    software: str(g('Software')),
    rating: ratingRaw !== null && ratingRaw >= -1 && ratingRaw <= 5 ? Math.round(ratingRaw) : null,
    label: str(g('Label') ?? g('ColorLabel')),
    pick: num(g('PickLabel')),
    keywords: [...new Set([...arr(g('Subject')), ...arr(g('Keywords'))])],
    hierarchical: [...new Set(hierarchical)],
    regions: regionsFrom(t),
    raw: clean(t),
    owned: { embedded: ownedFromTags({ ...embedded }), sidecar: sidecar ? ownedFromTags({ ...sidecar }) : null },
    extractedWith: `exiftool ${version}`
  }
}

export async function readMetadata(path: string, sidecar: string | null): Promise<MetadataRecord> {
  const tool = exiftool()
  const side = sidecar
    ? tool.read(sidecar).catch((err: unknown) => {
        // Unreadable sidecar: embedded metadata still loads, but the sidecar's ratings/keywords are missing from this read.
        log.warn('sidecar unreadable', { sidecar, err: String(err) })
        return null
      })
    : null
  const [embedded, sideTags, version] = await Promise.all([tool.read(path), side, tool.version()])
  return normalise(embedded, sideTags, version)
}

/** One ExifTool group of the "All Metadata" dump (META-03), e.g. `EXIF`, `MakerNotes`, `XMP (sidecar)`. */
export interface MetadataGroup {
  group: string
  tags: Record<string, unknown>
}

/** Raw tags keyed by ExifTool family-0 group (`-G`), sidecar groups suffixed; read on demand for the inspector. */
export async function readMetadataGroups(path: string, sidecar: string | null): Promise<MetadataGroup[]> {
  const tool = exiftool()
  const readArgs = ['-struct', '-G', '-api', 'largefilesupport=1']
  const [embedded, side] = await Promise.all([tool.read(path, { readArgs }), sidecar ? tool.read(sidecar, { readArgs }).catch(() => null) : null])
  const groups = new Map<string, Record<string, unknown>>()
  const add = (tags: Record<string, unknown>, suffix: string) => {
    for (const [key, v] of Object.entries(clean(tags))) {
      const i = key.indexOf(':')
      // Values exiftool-vendored adds without a group (parsed GPS, zone) duplicate grouped tags.
      if (i < 0) continue
      const g = `${key.slice(0, i)}${suffix}`
      let bucket = groups.get(g)
      if (!bucket) groups.set(g, (bucket = {}))
      bucket[key.slice(i + 1)] = v
    }
  }
  // Spreading gives an anonymous object type, which (unlike the `Tags` interface) is assignable to a Record.
  add({ ...embedded }, '')
  if (side) add({ ...side }, ' (sidecar)')
  return [...groups].map(([group, tags]) => ({ group, tags }))
}

export async function writeSidecar(path: string, tags: WriteTags): Promise<void> {
  await exiftool().write(path, tags, { writeArgs: ['-overwrite_original'] })
}
