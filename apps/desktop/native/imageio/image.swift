// Still images: ImageIO decode, CIRAWFilter full RAW decode, sRGB output (JPEG / packed RGB / 16-bit TIFF).

import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
let ciContext = CIContext(options: [.cacheIntermediates: false, .name: "ck-imageio"])
/// Chromium's practical decode limit; full renders are capped to this edge and report `capped`.
let maxFullEdge = 16384
let maxPixels = 600_000_000

func fileURL(_ path: String) throws -> URL {
  guard FileManager.default.isReadableFile(atPath: path) else { throw HelperError("notfound", "file not readable") }
  return URL(fileURLWithPath: path)
}

func openSource(_ url: URL) throws -> CGImageSource {
  guard let src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
    CGImageSourceGetCount(src) > 0, CGImageSourceGetType(src) != nil
  else { throw HelperError("unsupported", "ImageIO cannot open this file") }
  return src
}

func isRawType(_ uti: String?, _ url: URL) -> Bool {
  if let uti, let t = UTType(uti), t.conforms(to: .rawImage) { return true }
  if let t = UTType(filenameExtension: url.pathExtension.lowercased()), t.conforms(to: .rawImage) { return true }
  return false
}

struct SourceInfo {
  let uti: String
  let index: Int
  let width: Int
  let height: Int
  let orientation: Int
  let hasAlpha: Bool
  let depth: Int
  let frameCount: Int
  let animated: Bool
  let gainMap: Bool
  let hdr: Bool
  let raw: Bool
  let props: [CFString: Any]
}

func sourceInfo(_ src: CGImageSource, _ url: URL) -> SourceInfo {
  let uti = (CGImageSourceGetType(src) as String?) ?? ""
  let idx = CGImageSourceGetPrimaryImageIndex(src)
  let props = (CGImageSourceCopyPropertiesAtIndex(src, idx, nil) as? [CFString: Any]) ?? [:]
  let file = (CGImageSourceCopyProperties(src, nil) as? [CFString: Any]) ?? [:]
  let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
  let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
  let o = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
  let count = CGImageSourceGetCount(src)
  var animated = false
  if count > 1 {
    animated =
      file[kCGImagePropertyGIFDictionary] != nil || props[kCGImagePropertyGIFDictionary] != nil
      || file[kCGImagePropertyPNGDictionary] != nil && props[kCGImagePropertyAPNGDelayTime as CFString] != nil
      || file[kCGImagePropertyWebPDictionary] != nil || props[kCGImagePropertyWebPDictionary] != nil
      || file[kCGImagePropertyHEICSDictionary] != nil || props[kCGImagePropertyHEICSDictionary] != nil
      || uti == "public.heics" || uti == "public.avis" || uti == "com.compuserve.gif"
  }
  if !animated, let png = props[kCGImagePropertyPNGDictionary] as? [CFString: Any], png[kCGImagePropertyAPNGDelayTime] != nil {
    animated = count > 1
  }
  var gain = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, idx, kCGImageAuxiliaryDataTypeHDRGainMap) != nil
  if #available(macOS 15.0, *), !gain {
    gain = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, idx, kCGImageAuxiliaryDataTypeISOGainMap) != nil
  }
  let depth = (props[kCGImagePropertyDepth] as? NSNumber)?.intValue ?? 8
  let isFloat = (props[kCGImagePropertyIsFloat] as? NSNumber)?.boolValue ?? false
  let colorModelHDR = (props[kCGImagePropertyProfileName] as? String).map { $0.contains("PQ") || $0.contains("HLG") } ?? false
  return SourceInfo(
    uti: uti, index: idx, width: w, height: h, orientation: o,
    hasAlpha: (props[kCGImagePropertyHasAlpha] as? NSNumber)?.boolValue ?? false,
    depth: depth, frameCount: count, animated: animated, gainMap: gain,
    hdr: gain || isFloat || colorModelHDR, raw: isRawType(uti, url), props: props)
}

/// Pixel size after applying EXIF orientation.
func orientedSize(_ w: Int, _ h: Int, _ o: Int) -> (Int, Int) { o >= 5 && o <= 8 ? (h, w) : (w, h) }

func infoDict(_ i: SourceInfo) -> Result {
  let (ow, oh) = orientedSize(i.width, i.height, i.orientation)
  return [
    "uti": i.uti, "width": ow, "height": oh, "pixelWidth": i.width, "pixelHeight": i.height,
    "orientation": i.orientation, "hasAlpha": i.hasAlpha, "depth": i.depth, "frameCount": i.frameCount,
    "animated": i.animated, "gainMap": i.gainMap, "hdr": i.hdr, "raw": i.raw
  ]
}

func opInfo(_ a: Args) throws -> Result {
  let url = try fileURL(try a.str("path"))
  let src = try openSource(url)
  var r = infoDict(sourceInfo(src, url))
  if r["raw"] as? Bool == true {
    let f = CIRAWFilter(imageURL: url)
    r["rawSupported"] = f != nil
    if let f {
      let n = f.nativeSize
      let (w, h) = orientedSize(Int(n.width), Int(n.height), Int(f.orientation.rawValue))
      r["rawWidth"] = w
      r["rawHeight"] = h
    }
  }
  return r
}

// MARK: - Output encoding

enum OutFormat: String { case jpeg, rgb, tiff16, png }

/// Flattens alpha over white (grid/analysis have no alpha) and renders to sRGB.
func renderCG(_ img: CIImage, flatten: Bool, sixteen: Bool) throws -> CGImage {
  var im = img
  let ext = im.extent.integral
  if flatten { im = im.composited(over: CIImage(color: .white).cropped(to: ext)) }
  guard let cg = ciContext.createCGImage(im, from: ext, format: sixteen ? .RGBA16 : .RGBA8, colorSpace: srgb) else {
    throw HelperError("failed", "CoreImage render failed")
  }
  return cg
}

func writeOut(_ cg: CGImage, _ fmt: OutFormat, _ out: String, quality: Double) throws -> Int {
  let url = URL(fileURLWithPath: out)
  try? FileManager.default.removeItem(at: url)
  switch fmt {
  case .rgb:
    let w = cg.width
    let h = cg.height
    var rgba = [UInt8](repeating: 0, count: w * h * 4)
    let ok = rgba.withUnsafeMutableBytes { buf -> Bool in
      guard
        let ctx = CGContext(
          data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: srgb,
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      else { return false }
      ctx.interpolationQuality = .none
      ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    if !ok { throw HelperError("failed", "bitmap context failed") }
    var rgb = Data(count: w * h * 3)
    rgb.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
      let d = dst.bindMemory(to: UInt8.self)
      var j = 0
      for i in stride(from: 0, to: rgba.count, by: 4) {
        d[j] = rgba[i]
        d[j + 1] = rgba[i + 1]
        d[j + 2] = rgba[i + 2]
        j += 3
      }
    }
    try rgb.write(to: url)
    return rgb.count
  case .jpeg, .tiff16, .png:
    let type: UTType = fmt == .jpeg ? .jpeg : fmt == .png ? .png : .tiff
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil) else {
      throw HelperError("failed", "cannot create output")
    }
    var opts: [CFString: Any] = [:]
    if fmt == .jpeg { opts[kCGImageDestinationLossyCompressionQuality] = quality }
    if fmt == .tiff16 { opts[kCGImagePropertyTIFFDictionary] = [kCGImagePropertyTIFFCompression: 5] }
    CGImageDestinationAddImage(dest, cg, opts as CFDictionary)
    if !CGImageDestinationFinalize(dest) { throw HelperError("failed", "encode failed") }
    return ((try? FileManager.default.attributesOfItem(atPath: out)[.size]) as? NSNumber)?.intValue ?? 0
  }
}

func lanczos(_ img: CIImage, toEdge edge: Int) -> CIImage {
  let e = img.extent
  let longEdge = max(e.width, e.height)
  if longEdge <= CGFloat(edge) { return img }
  let s = CGFloat(edge) / longEdge
  let f = CIFilter(name: "CILanczosScaleTransform")!
  f.setValue(img, forKey: kCIInputImageKey)
  f.setValue(s, forKey: kCIInputScaleKey)
  f.setValue(1.0, forKey: kCIInputAspectRatioKey)
  let out = f.outputImage ?? img
  return out.transformed(by: CGAffineTransform(translationX: -out.extent.origin.x, y: -out.extent.origin.y))
}

// MARK: - Decode paths

struct Decoded {
  let image: CIImage
  /// 'raw' = sensor data through CIRAWFilter, 'imageio' = ImageIO pixels, 'embedded' = camera's embedded preview.
  let engine: String
  /// Oriented size of the full-resolution source.
  let srcW: Int
  let srcH: Int
}

/// Full RAW decode from sensor data (Fuji X-Trans, Canon CR2/CR3, Nikon NEF, DNG/ProRAW, …).
func decodeRaw(_ url: URL, maxEdge: Int?, opts: Args) -> Decoded? {
  guard let f = CIRAWFilter(imageURL: url) else { return nil }
  let native = f.nativeSize
  guard native.width > 0, native.height > 0 else { return nil }
  if f.isLensCorrectionSupported { f.isLensCorrectionEnabled = opts.optBool("lensCorrection") ?? true }
  if let ev = opts.optDouble("exposure") { f.exposure = Float(ev) }
  if let b = opts.optDouble("boost") { f.boostAmount = Float(b) }
  let long = max(native.width, native.height)
  if let maxEdge, CGFloat(maxEdge) < long {
    // Lets the RAW engine demosaic at reduced size (much faster for thumbnails/analysis).
    f.scaleFactor = Float(CGFloat(maxEdge) / long)
    if opts.optBool("draft") == true { f.isDraftModeEnabled = true }
  }
  guard var img = f.outputImage, !img.extent.isInfinite, img.extent.width > 0 else { return nil }
  img = img.transformed(by: CGAffineTransform(translationX: -img.extent.origin.x, y: -img.extent.origin.y))
  let (sw, sh) = orientedSize(Int(native.width), Int(native.height), Int(f.orientation.rawValue))
  return Decoded(image: img, engine: "raw", srcW: sw, srcH: sh)
}

func thumbnail(_ src: CGImageSource, _ idx: Int, maxEdge: Int, always: Bool) -> CGImage? {
  let o: [CFString: Any] = [
    always ? kCGImageSourceCreateThumbnailFromImageAlways : kCGImageSourceCreateThumbnailFromImageIfAbsent: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: maxEdge,
    kCGImageSourceShouldCacheImmediately: true
  ]
  return CGImageSourceCreateThumbnailAtIndex(src, idx, o as CFDictionary)
}

func decodeImageIO(_ src: CGImageSource, _ info: SourceInfo, maxEdge: Int?) -> CIImage? {
  let (ow, oh) = orientedSize(info.width, info.height, info.orientation)
  if let maxEdge, max(ow, oh) > maxEdge {
    guard let cg = thumbnail(src, info.index, maxEdge: maxEdge, always: true) else { return nil }
    return CIImage(cgImage: cg)
  }
  guard let cg = CGImageSourceCreateImageAtIndex(src, info.index, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
  else { return nil }
  var img = CIImage(cgImage: cg)
  if info.orientation > 1, let o = CGImagePropertyOrientation(rawValue: UInt32(info.orientation)) { img = img.oriented(o) }
  return img.transformed(by: CGAffineTransform(translationX: -img.extent.origin.x, y: -img.extent.origin.y))
}

/// Picks the best engine: RAW sensor decode → ImageIO pixels → embedded preview.
func decode(_ path: String, maxEdge: Int?, rawOpts: Args, preferEmbedded: Bool = false) throws -> (Decoded, SourceInfo) {
  let url = try fileURL(path)
  let src = try openSource(url)
  let info = sourceInfo(src, url)
  if info.width * info.height > maxPixels { throw HelperError("unsupported", "image too large") }
  let (ow, oh) = orientedSize(info.width, info.height, info.orientation)
  if info.raw && !preferEmbedded, let d = decodeRaw(url, maxEdge: maxEdge, opts: rawOpts) {
    return (d, info)
  }
  if !info.raw || !preferEmbedded, let img = decodeImageIO(src, info, maxEdge: maxEdge) {
    // ImageIO on an unsupported RAW returns only the embedded preview: report it honestly.
    let fromPreview = info.raw && (Int(img.extent.width) < ow / 2 && Int(img.extent.height) < oh / 2)
    return (Decoded(image: img, engine: fromPreview ? "embedded" : "imageio", srcW: ow, srcH: oh), info)
  }
  if let cg = thumbnail(src, info.index, maxEdge: maxEdge ?? 8192, always: false) {
    return (Decoded(image: CIImage(cgImage: cg), engine: "embedded", srcW: ow, srcH: oh), info)
  }
  throw HelperError("unsupported", "no decoder produced pixels")
}

func opRender(_ a: Args) throws -> Result {
  let path = try a.str("path")
  let out = try a.str("out")
  let fmt = OutFormat(rawValue: a.optStr("format") ?? "jpeg") ?? .jpeg
  let req = a.optInt("maxPixel")
  let edge = min(req ?? maxFullEdge, maxFullEdge)
  let (d, info) = try decode(path, maxEdge: edge, rawOpts: a.dict("raw"), preferEmbedded: a.optBool("embedded") ?? false)
  let img = lanczos(d.image, toEdge: edge)
  let cg = try autoreleasepool { try renderCG(img, flatten: fmt != .png && info.hasAlpha, sixteen: fmt == .tiff16) }
  let bytes = try writeOut(cg, fmt, out, quality: a.optDouble("quality") ?? 0.9)
  var r = infoDict(info)
  r["path"] = out
  r["bytes"] = bytes
  r["outWidth"] = cg.width
  r["outHeight"] = cg.height
  r["engine"] = d.engine
  r["width"] = d.srcW
  r["height"] = d.srcH
  r["capped"] = req == nil && max(d.srcW, d.srcH) > maxFullEdge
  if info.raw { r["rawSupported"] = d.engine == "raw" }
  return r
}

/// Fast thumbnail via ImageIO (embedded preview when present and large enough, otherwise a full decode).
func opThumb(_ a: Args) throws -> Result {
  let url = try fileURL(try a.str("path"))
  let out = try a.str("out")
  let fmt = OutFormat(rawValue: a.optStr("format") ?? "jpeg") ?? .jpeg
  let edge = max(16, min(a.optInt("maxPixel") ?? 512, 4096))
  let src = try openSource(url)
  let info = sourceInfo(src, url)
  guard let cg0 = thumbnail(src, info.index, maxEdge: edge, always: a.optBool("always") ?? true) else {
    throw HelperError("unsupported", "no thumbnail")
  }
  let cg = try renderCG(CIImage(cgImage: cg0), flatten: fmt != .png && info.hasAlpha, sixteen: false)
  let bytes = try writeOut(cg, fmt, out, quality: a.optDouble("quality") ?? 0.85)
  var r = infoDict(info)
  r["path"] = out
  r["bytes"] = bytes
  r["outWidth"] = cg.width
  r["outHeight"] = cg.height
  return r
}

/// Apple ContentIdentifier pairing a Live Photo still with its motion part (MakerApple tag 17 / QuickTime metadata).
func opLiveId(_ a: Args) throws -> Result {
  guard let paths = a["paths"] as? [String] else { throw HelperError("invalid", "paths required") }
  var ids: [Any] = []
  for p in paths {
    let url = URL(fileURLWithPath: p)
    let ext = url.pathExtension.lowercased()
    if let t = UTType(filenameExtension: ext), t.conforms(to: .movie) || t.conforms(to: .audiovisualContent) {
      ids.append((try? videoContentId(url)) ?? NSNull())
    } else if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let props = CGImageSourceCopyPropertiesAtIndex(src, CGImageSourceGetPrimaryImageIndex(src), nil) as? [CFString: Any],
      let apple = props[kCGImagePropertyMakerAppleDictionary] as? [String: Any], let cid = apple["17"] as? String
    {
      ids.append(cid)
    } else {
      ids.append(NSNull())
    }
  }
  return ["ids": ids]
}

/// Every type ImageIO / AVFoundation can read, with filename extensions (used to verify shared/formats.ts).
func opTypes() throws -> Result {
  func exts(_ ids: [String]) -> [[String: Any]] {
    ids.map { id in
      ["uti": id, "exts": UTType(id)?.tags[.filenameExtension] ?? [], "raw": UTType(id)?.conforms(to: .rawImage) ?? false]
    }
  }
  let images = (CGImageSourceCopyTypeIdentifiers() as? [String]) ?? []
  let videos = videoTypeIdentifiers()
  return ["images": exts(images), "videos": exts(videos), "rawCameras": CIRAWFilter.supportedCameraModels.count]
}
