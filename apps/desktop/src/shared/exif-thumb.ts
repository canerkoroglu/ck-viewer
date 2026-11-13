/**
 * Embedded EXIF thumbnail extractor (IFD1 JPEGInterchangeFormat) for JPEG and TIFF-based RAW files.
 * Works on the first bytes of a file only (the scanner already reads 64 KiB for the quick hash),
 * so the first grid tiles can appear before any image is decoded.
 */

export interface ExifThumb {
  /** JPEG bytes of the embedded thumbnail (copy). */
  jpeg: Uint8Array
  /** IFD0 orientation (1–8) that also applies to the thumbnail. */
  orientation: number
}

function readTiff(buf: Uint8Array, tiff: number): ExifThumb | null {
  if (tiff + 8 > buf.length) return null
  const le = buf[tiff] === 0x49 && buf[tiff + 1] === 0x49
  const be = buf[tiff] === 0x4d && buf[tiff + 1] === 0x4d
  if (!le && !be) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const u16 = (o: number) => dv.getUint16(o, le)
  const u32 = (o: number) => dv.getUint32(o, le)
  const magic = u16(tiff + 2)
  // 42 = TIFF; 0x4f52 = Olympus ORF ('RO'); 0x55 = Panasonic RW2.
  if (magic !== 42 && magic !== 0x4f52 && magic !== 0x55) return null

  let orientation = 1
  let off: number | null = null
  let len: number | null = null
  let ifd = tiff + u32(tiff + 4)
  for (let index = 0; index < 2 && ifd > tiff && ifd + 2 <= buf.length; index++) {
    const n = u16(ifd)
    if (n > 512 || ifd + 2 + n * 12 + 4 > buf.length) return null
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12
      const tag = u16(e)
      const type = u16(e + 2)
      const value = type === 3 ? u16(e + 8) : u32(e + 8)
      if (index === 0 && tag === 0x0112) orientation = value >= 1 && value <= 8 ? value : 1
      if (index === 1 && tag === 0x0201) off = value
      if (index === 1 && tag === 0x0202) len = value
    }
    ifd = tiff + u32(ifd + 2 + n * 12)
  }
  if (off === null || len === null || len < 1024) return null
  const start = tiff + off
  if (start + len > buf.length) return null
  if (buf[start] !== 0xff || buf[start + 1] !== 0xd8) return null
  return { jpeg: buf.slice(start, start + len), orientation }
}

export function extractExifThumb(buf: Uint8Array): ExifThumb | null {
  if (buf.length < 16) return null
  // JPEG: walk segments until APP1 'Exif\0\0'.
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2
    while (p + 4 <= buf.length) {
      if (buf[p] !== 0xff) return null
      const marker = buf[p + 1]
      if (marker === 0xda || marker === 0xd9) return null
      const size = (buf[p + 2] << 8) | buf[p + 3]
      if (
        marker === 0xe1 &&
        buf[p + 4] === 0x45 &&
        buf[p + 5] === 0x78 &&
        buf[p + 6] === 0x69 &&
        buf[p + 7] === 0x66 &&
        buf[p + 8] === 0 &&
        buf[p + 9] === 0
      ) {
        return readTiff(buf, p + 10)
      }
      p += 2 + size
    }
    return null
  }
  // TIFF-based RAW (CR2, NEF, ARW, DNG, ORF, RW2, PEF...).
  return readTiff(buf, 0)
}
