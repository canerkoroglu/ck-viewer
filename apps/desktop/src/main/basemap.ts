import { open, type FileHandle } from 'node:fs/promises'
import { PMTiles, TileType, type RangeResponse, type Source } from 'pmtiles'
import { log } from '../node/log'

/**
 * Bundled world map (resources/map/world-lowzoom.pmtiles, built by scripts/fetch-basemap.mjs): a read-only PMTiles
 * archive served as `ck://map/base/{z}/{x}/{y}.webp` without any network. No Electron imports (unit-tested).
 */

class FileSource implements Source {
  constructor(
    private readonly fh: FileHandle,
    private readonly key: string
  ) {}
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await this.fh.read(buf, 0, length, offset)
    // pmtiles expects an ArrayBuffer of exactly the bytes read (the last range may be short).
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) }
  }
  getKey(): string {
    return this.key
  }
}

const MIME: Partial<Record<TileType, string>> = {
  [TileType.Png]: 'image/png',
  [TileType.Jpeg]: 'image/jpeg',
  [TileType.Webp]: 'image/webp',
  [TileType.Avif]: 'image/avif',
  [TileType.Mvt]: 'application/x-protobuf'
}

export class Basemap {
  private constructor(
    private readonly archive: PMTiles,
    readonly type: string,
    readonly maxZoom: number
  ) {}

  /** Opens an archive; null when the file is missing or not a readable PMTiles v3 archive. */
  static async open(file: string): Promise<Basemap | null> {
    let fh: FileHandle
    try {
      fh = await open(file, 'r')
    } catch {
      return null // not built (pnpm fetch:basemap) or not packaged
    }
    try {
      const archive = new PMTiles(new FileSource(fh, file))
      const h = await archive.getHeader()
      return new Basemap(archive, MIME[h.tileType] ?? 'application/octet-stream', h.maxZoom)
    } catch (err) {
      log.warn('bundled basemap unreadable', { file, err: String(err) })
      await fh.close()
      return null
    }
  }

  /** Tile bytes, or null outside the archive (zoom too deep, invalid coordinates, absent tile). */
  async tile(z: number, x: number, y: number): Promise<Buffer | null> {
    const n = 2 ** z
    if (z > this.maxZoom || x >= n || y >= n) return null
    const r = await this.archive.getZxy(z, x, y)
    return r ? Buffer.from(r.data) : null
  }
}

/** `/{z}/{x}/{y}` with an optional image extension → coordinates; null for anything else. */
export function basemapTilePath(path: string): { z: number; x: number; y: number } | null {
  const m = /^\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})(?:\.(?:webp|png|jpg|jpeg))?$/.exec(path)
  if (!m) return null
  const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return x < 2 ** z && y < 2 ** z ? { z, x, y } : null
}
