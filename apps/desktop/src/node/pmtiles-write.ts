import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { zxyToTileId } from 'pmtiles'

/**
 * Minimal PMTiles v3 writer (single root directory, gzip-compressed directory and metadata, deduplicated and
 * run-length encoded tile contents, clustered). Used by scripts/fetch-basemap.mjs to build the bundled world map and
 * by tests for fixture archives; the app only reads archives (pmtiles package). Plain erasable TypeScript, so Node
 * runs it directly from the build script.
 * Spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 */

export interface PmTile {
  z: number
  x: number
  y: number
  data: Uint8Array
}

export interface PmArchiveOptions {
  /** PMTiles TileType: 1 mvt, 2 png, 3 jpeg, 4 webp, 5 avif. */
  tileType: number
  /** Optional JSON metadata (name, attribution, …). */
  metadata?: Record<string, unknown>
  /** [west, south, east, north]; defaults to the whole Web Mercator world. */
  bounds?: [number, number, number, number]
}

interface Entry {
  tileId: number
  offset: number
  length: number
  runLength: number
}

/** Clients read the header and root directory with one 16 KiB request. */
const ROOT_LIMIT = 16384
const HEADER_BYTES = 127

class Bytes {
  private parts: number[] = []
  varint(n: number): void {
    let v = n
    while (v >= 0x80) {
      this.parts.push((v % 0x80) | 0x80)
      v = Math.floor(v / 0x80)
    }
    this.parts.push(v)
  }
  done(): Buffer {
    return Buffer.from(this.parts)
  }
}

function serializeDirectory(entries: Entry[]): Buffer {
  const b = new Bytes()
  b.varint(entries.length)
  let last = 0
  for (const e of entries) {
    b.varint(e.tileId - last)
    last = e.tileId
  }
  for (const e of entries) b.varint(e.runLength)
  for (const e of entries) b.varint(e.length)
  entries.forEach((e, i) => {
    const prev = entries[i - 1]
    // 0 = directly after the previous entry's data; otherwise offset + 1.
    b.varint(prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1)
  })
  return gzipSync(b.done())
}

const u64 = (buf: Buffer, at: number, v: number) => buf.writeBigUInt64LE(BigInt(v), at)
const e7 = (deg: number) => Math.round(deg * 1e7)

/** Builds a complete archive in memory. Throws when the root directory does not fit the 16 KiB first read. */
export function writePmtiles(tiles: readonly PmTile[], opts: PmArchiveOptions): Buffer {
  if (!tiles.length) throw new Error('writePmtiles: no tiles')
  const sorted = tiles.map((t) => ({ id: zxyToTileId(t.z, t.x, t.y), t })).sort((a, b) => a.id - b.id)
  const entries: Entry[] = []
  const chunks: Uint8Array[] = []
  const byHash = new Map<string, { offset: number; length: number }>()
  let size = 0
  let lastHash = ''
  for (const { id, t } of sorted) {
    const hash = createHash('sha1').update(t.data).digest('hex')
    const prev = entries.at(-1)
    if (prev && hash === lastHash && prev.tileId + prev.runLength === id) {
      prev.runLength++
      continue
    }
    let at = byHash.get(hash)
    if (!at) {
      at = { offset: size, length: t.data.byteLength }
      byHash.set(hash, at)
      chunks.push(t.data)
      size += t.data.byteLength
    }
    entries.push({ tileId: id, offset: at.offset, length: at.length, runLength: 1 })
    lastHash = hash
  }
  const root = serializeDirectory(entries)
  if (HEADER_BYTES + root.length > ROOT_LIMIT)
    throw new Error(`writePmtiles: root directory too large (${root.length} bytes); leaf directories are not supported`)
  const meta = gzipSync(Buffer.from(JSON.stringify(opts.metadata ?? {})))
  const zooms = tiles.map((t) => t.z)
  const minZoom = Math.min(...zooms)
  const maxZoom = Math.max(...zooms)
  const [w, s, e, n] = opts.bounds ?? [-180, -85.0511287798, 180, 85.0511287798]

  const h = Buffer.alloc(HEADER_BYTES)
  h.write('PMTiles', 0, 'ascii')
  h.writeUInt8(3, 7)
  const rootAt = HEADER_BYTES
  const metaAt = rootAt + root.length
  const dataAt = metaAt + meta.length
  u64(h, 8, rootAt)
  u64(h, 16, root.length)
  u64(h, 24, metaAt)
  u64(h, 32, meta.length)
  u64(h, 40, dataAt) // no leaf directories
  u64(h, 48, 0)
  u64(h, 56, dataAt)
  u64(h, 64, size)
  u64(h, 72, sorted.length)
  u64(h, 80, entries.length)
  u64(h, 88, byHash.size)
  h.writeUInt8(1, 96) // clustered: data is in tile-id order
  h.writeUInt8(2, 97) // internal compression: gzip
  h.writeUInt8(1, 98) // tile compression: none (images)
  h.writeUInt8(opts.tileType, 99)
  h.writeUInt8(minZoom, 100)
  h.writeUInt8(maxZoom, 101)
  h.writeInt32LE(e7(w), 102)
  h.writeInt32LE(e7(s), 106)
  h.writeInt32LE(e7(e), 110)
  h.writeInt32LE(e7(n), 114)
  h.writeUInt8(minZoom, 118)
  h.writeInt32LE(e7((w + e) / 2), 119)
  h.writeInt32LE(e7((s + n) / 2), 123)
  return Buffer.concat([h, root, meta, ...chunks])
}
