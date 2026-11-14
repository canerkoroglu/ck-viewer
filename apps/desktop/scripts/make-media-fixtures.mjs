#!/usr/bin/env node
/**
 * Builds the media-compatibility fixture set (not shipped) in .cache/fixtures/media/:
 *   - real camera RAW samples from raw.pixls.us (CC0): Fujifilm X-Trans RAF, Canon CR3 + CR2, Nikon NEF, Pentax DNG
 *     (URLs + SHA-256 pinned below; verified after download)
 *   - HEIC (sips), HEIC rotated via EXIF orientation 6, HEIF, AVIF (sharp), PSD / JPEG 2000 / TGA / OpenEXR / BMP / ICO
 *     (ImageIO encoders), animated GIF (ImageIO)
 *   - a Live Photo pair (IMG_0001.HEIC + IMG_0001.MOV sharing an Apple ContentIdentifier), a same-stem pair with
 *     different identifiers that must NOT pair, an H.264 MP4, a portrait (90° preferredTransform) H.264 MOV, and a
 *     ProRes 422 MOV that Chromium cannot play (AVFoundation via a tiny Swift tool compiled here)
 * macOS only. Existing files are kept; `--force` rebuilds everything.
 *   node scripts/make-media-fixtures.mjs [outDir]
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const force = args.includes('--force')
const out = args.find((a) => !a.startsWith('--')) ?? join(root, '.cache/fixtures/media')
const PIXLS = 'https://raw.pixls.us/data'

/** CC0 samples from raw.pixls.us (each < 40 MB). */
export const RAW_SAMPLES = [
  {
    name: 'fuji-xt20.RAF',
    url: `${PIXLS}/Fujifilm/X-T20/DSCF0527.RAF`,
    sha256: 'a23045101b2912e64f154100d646c228c0d16585d21e95e0d1a006e537f7784c',
    sensor: [6000, 4000]
  },
  {
    name: 'canon-eosrp.CR3',
    url: `${PIXLS}/Canon/EOS%20RP/Canon_EOS_RP_CRAW_ISO_100_nocrop_nodual.CR3`,
    sha256: 'bd3270610593d37ff8a399908bb9406a4e32f9151d55bf19ac1cf8f10d787b46',
    sensor: [6240, 4160]
  },
  {
    name: 'canon-200d.CR2',
    url: `${PIXLS}/Canon/EOS%20200D/IMG_1813.CR2`,
    sha256: 'ffed1191fc4d832f847274a4ec1c5e34e50083a5aeedee3d5dd8a24f707e9ede',
    sensor: [6000, 4000]
  },
  {
    name: 'nikon-d3500.NEF',
    url: `${PIXLS}/Nikon/D3500/DSC_0043.NEF`,
    sha256: 'b53395f74674588a63f6b667325c5a2b400f26cba72ff402a65ddd02c5f841d5',
    sensor: [6000, 4000]
  },
  {
    name: 'pentax-kx.DNG',
    url: `${PIXLS}/Pentax/K-x/IMGP6431.DNG`,
    sha256: '7a594b66b54f99bb5aba4627c78abfc41213d6911ea54e4f5d2dd6c8505f6968',
    sensor: [4288, 2848]
  }
]

const TOOL_SRC = String.raw`
import AVFoundation
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
func fail(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }
func load(_ p: String) -> CGImage {
  guard let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil), let i = CGImageSourceCreateImageAtIndex(s, 0, nil) else { fail("load " + p) }
  return i
}
func save(_ img: CGImage, _ out: String, _ uti: String, _ props: [CFString: Any] = [:]) {
  guard let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, uti as CFString, 1, nil) else { fail("dest " + uti) }
  CGImageDestinationAddImage(d, img, props as CFDictionary)
  if !CGImageDestinationFinalize(d) { fail("finalize " + uti) }
}
func pixelBuffer(_ img: CGImage, _ w: Int, _ h: Int, _ t: Double) -> CVPixelBuffer {
  var pb: CVPixelBuffer?
  CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32ARGB, [kCVPixelBufferCGImageCompatibilityKey: true, kCVPixelBufferCGBitmapContextCompatibilityKey: true] as CFDictionary, &pb)
  let b = pb!
  CVPixelBufferLockBaseAddress(b, [])
  let ctx = CGContext(data: CVPixelBufferGetBaseAddress(b), width: w, height: h, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(b), space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
  let scale = max(Double(w) / Double(img.width), Double(h) / Double(img.height)) * 1.15
  let dw = Double(img.width) * scale, dh = Double(img.height) * scale
  ctx.draw(img, in: CGRect(x: -(dw - Double(w)) * t, y: -(dh - Double(h)) / 2, width: dw, height: dh))
  CVPixelBufferUnlockBaseAddress(b, [])
  return b
}
switch a[1] {
case "heic": // in out orientation contentId|-
  var p: [CFString: Any] = [kCGImagePropertyOrientation: Int(a[4])!, kCGImageDestinationLossyCompressionQuality: 0.8]
  if a[5] != "-" { p[kCGImagePropertyMakerAppleDictionary] = ["17": a[5]] }
  save(load(a[2]), a[3], UTType.heic.identifier, p)
case "encode": // in out uti
  save(load(a[2]), a[3], a[4])
case "gif": // in out frames
  let img = load(a[2])
  let n = Int(a[4])!
  guard let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[3]) as CFURL, UTType.gif.identifier as CFString, n, nil) else { fail("gif") }
  CGImageDestinationSetProperties(d, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
  for i in 0..<n {
    let w = img.width / 2, h = img.height / 2
    let r = CGRect(x: (img.width - w) * i / max(1, n - 1), y: (img.height - h) / 2, width: w, height: h)
    CGImageDestinationAddImage(d, img.cropping(to: r)!, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.2]] as CFDictionary)
  }
  if !CGImageDestinationFinalize(d) { fail("gif finalize") }
case "mov": // in out h264|prores seconds contentId|- rotate(0|90) fileType(mov|mp4)
  let img = load(a[2])
  let url = URL(fileURLWithPath: a[3])
  try? FileManager.default.removeItem(at: url)
  let w = 640, h = 360, fps: Int32 = 30
  let secs = Double(a[5])!
  let w0 = try! AVAssetWriter(outputURL: url, fileType: a[8] == "mp4" ? .mp4 : .mov)
  let codec: AVVideoCodecType = a[4] == "prores" ? .proRes422 : .h264
  let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: codec, AVVideoWidthKey: w, AVVideoHeightKey: h])
  input.expectsMediaDataInRealTime = false
  if a[7] == "90" { input.transform = CGAffineTransform(rotationAngle: .pi / 2) }
  let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
  w0.add(input)
  if a[6] != "-" {
    let m = AVMutableMetadataItem()
    m.identifier = .quickTimeMetadataContentIdentifier
    m.dataType = kCMMetadataBaseDataType_UTF8 as String
    m.value = a[6] as NSString
    w0.metadata = [m]
  }
  w0.startWriting()
  w0.startSession(atSourceTime: .zero)
  let frames = Int(secs * Double(fps))
  for i in 0..<frames {
    while !input.isReadyForMoreMediaData { usleep(2000) }
    adaptor.append(pixelBuffer(img, w, h, Double(i) / Double(max(1, frames - 1))), withPresentationTime: CMTime(value: CMTimeValue(i), timescale: fps))
  }
  input.markAsFinished()
  let sem = DispatchSemaphore(value: 0)
  w0.finishWriting { sem.signal() }
  sem.wait()
  if w0.status != .completed { fail("writer: " + String(describing: w0.error)) }
default:
  fail("unknown command")
}
`

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

const run = (cmd, a) => execFileSync(cmd, a, { stdio: ['ignore', 'ignore', 'inherit'] })
const want = (p) => force || !existsSync(p)

async function fetchRaw(s, dir) {
  const dest = join(dir, s.name)
  if (!force && existsSync(dest) && (await sha256File(dest)) === s.sha256) return
  const r = await fetch(s.url)
  if (!r.ok) throw new Error(`${s.url}: HTTP ${r.status}`)
  const tmp = `${dest}.part`
  writeFileSync(tmp, Buffer.from(await r.arrayBuffer()))
  const got = await sha256File(tmp)
  if (got !== s.sha256) {
    rmSync(tmp, { force: true })
    throw new Error(`${s.name}: SHA-256 mismatch (${got})`)
  }
  renameSync(tmp, dest)
  console.log(`  raw  ${s.name}`)
}

/** A photographic source image: a library fixture portrait when available, else a synthetic gradient. */
async function sourceJpeg(dir) {
  const p = join(dir, 'source.jpg')
  if (!want(p)) return p
  const lib = join(root, '.cache/fixtures/library/home')
  const cand = existsSync(lib) ? readdirSync(lib).find((n) => n.toLowerCase().endsWith('.jpg')) : undefined
  const img = cand
    ? sharp(join(lib, cand)).resize(1600, 1200, { fit: 'cover' })
    : sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 40, g: 90, b: 160 } } }).composite([
        { input: Buffer.from('<svg width="1600" height="1200"><circle cx="500" cy="500" r="300" fill="#e8b04a"/></svg>') }
      ])
  await img.jpeg({ quality: 90 }).toFile(p)
  return p
}

if (process.platform !== 'darwin') {
  console.log('media fixtures need macOS (ImageIO / AVFoundation encoders); skipping')
  process.exit(0)
}

const work = join(out, '.tool')
mkdirSync(work, { recursive: true })
for (const d of ['raw', 'images', 'live', 'video']) mkdirSync(join(out, d), { recursive: true })

console.log('RAW samples (raw.pixls.us, CC0)')
await Promise.all(RAW_SAMPLES.map((s) => fetchRaw(s, join(out, 'raw'))))

const tool = join(work, 'fixtool')
const toolSrc = join(work, 'fixtool.swift')
if (force || !existsSync(tool)) {
  writeFileSync(toolSrc, TOOL_SRC)
  run('xcrun', ['swiftc', '-O', '-swift-version', '5', '-o', tool, toolSrc])
}

const src = await sourceJpeg(work)
const img = (n) => join(out, 'images', n)
console.log('images')
if (want(img('photo.heic'))) run('/usr/bin/sips', ['-s', 'format', 'heic', src, '--out', img('photo.heic')])
if (want(img('photo.heif'))) copyFileSync(img('photo.heic'), img('photo.heif'))
if (want(img('rotated-o6.heic'))) run(tool, ['heic', src, img('rotated-o6.heic'), '6', '-'])
if (want(img('photo.avif'))) await sharp(src).avif({ quality: 55 }).toFile(img('photo.avif'))
for (const [name, uti] of [
  ['photo.psd', 'com.adobe.photoshop-image'],
  ['photo.jp2', 'public.jpeg-2000'],
  ['photo.tga', 'com.truevision.tga-image'],
  ['photo.exr', 'com.ilm.openexr-image'],
  ['photo.bmp', 'com.microsoft.bmp']
]) {
  if (want(img(name))) run(tool, ['encode', src, img(name), uti])
}
if (want(img('icon.ico'))) {
  const small = join(work, 'icon.png')
  await sharp(src).resize(256, 256, { fit: 'cover' }).png().toFile(small)
  run(tool, ['encode', small, img('icon.ico'), 'com.microsoft.ico'])
}
if (want(img('animated.gif'))) run(tool, ['gif', src, img('animated.gif'), '6'])

console.log('Live Photos + video')
const live = (n) => join(out, 'live', n)
const CID = '6D4C1A7B-2E1F-4B8E-9D35-6E4A0C2B9F11'
if (want(live('IMG_0001.HEIC'))) run(tool, ['heic', src, live('IMG_0001.HEIC'), '1', CID])
if (want(live('IMG_0001.MOV'))) run(tool, ['mov', src, live('IMG_0001.MOV'), 'h264', '1.5', CID, '0', 'mov'])
// Same stem, different ContentIdentifier: two separate items.
if (want(live('IMG_0002.HEIC'))) run(tool, ['heic', src, live('IMG_0002.HEIC'), '1', 'A1B2C3D4-0000-4000-8000-000000000001'])
if (want(live('IMG_0002.MOV'))) run(tool, ['mov', src, live('IMG_0002.MOV'), 'h264', '1.0', 'A1B2C3D4-0000-4000-8000-000000000002', '0', 'mov'])
// Stem pairing without identifiers (exported Live Photos often lose them).
if (want(live('pair.jpg'))) copyFileSync(src, live('pair.jpg'))
if (want(live('pair.mov'))) run(tool, ['mov', src, live('pair.mov'), 'h264', '1.0', '-', '0', 'mov'])
writeFileSync(live('IMG_0001.AAE'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>\n')

const vid = (n) => join(out, 'video', n)
if (want(vid('clip-h264.mp4'))) run(tool, ['mov', src, vid('clip-h264.mp4'), 'h264', '2.0', '-', '0', 'mp4'])
if (want(vid('portrait-h264.mov'))) run(tool, ['mov', src, vid('portrait-h264.mov'), 'h264', '1.0', '-', '90', 'mov'])
if (want(vid('clip-prores.mov'))) run(tool, ['mov', src, vid('clip-prores.mov'), 'prores', '1.5', '-', '0', 'mov'])

const count = (d) => readdirSync(join(out, d)).filter((n) => statSync(join(out, d, n)).isFile()).length
console.log(`done: ${out} (raw ${count('raw')}, images ${count('images')}, live ${count('live')}, video ${count('video')})`)
