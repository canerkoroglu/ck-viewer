// Video: metadata + poster frames (AVAssetImageGenerator) and H.264/AAC proxies (AVAssetExportSession).

import AVFoundation
import CoreImage
import CoreMedia
import Foundation
import UniformTypeIdentifiers

func videoTypeIdentifiers() -> [String] { AVURLAsset.audiovisualTypes().map { $0.rawValue } }

func fourCC(_ v: FourCharCode) -> String {
  let bytes = [UInt8((v >> 24) & 0xFF), UInt8((v >> 16) & 0xFF), UInt8((v >> 8) & 0xFF), UInt8(v & 0xFF)]
  return String(bytes: bytes, encoding: .ascii)?.trimmingCharacters(in: .whitespaces) ?? "????"
}

/// Codecs Chromium (Electron, macOS) decodes in mp4/mov/webm: H.264, HEVC (hardware), VP8/VP9, AV1.
let chromiumVideo: Set<String> = ["avc1", "avc3", "hvc1", "hev1", "vp08", "vp09", "av01"]
/// Audio Chromium decodes in mp4: AAC, MP3, Opus, FLAC, (E)AC-3 on macOS.
let chromiumAudio: Set<String> = ["aac", "mp4a", ".mp3", "mp3", "opus", "Opus", "fLaC", "flac", "ac-3", "ec-3"]
let chromiumContainers: Set<String> = ["mp4", "m4v", "mov", "webm"]

func videoContentId(_ url: URL) throws -> String? {
  let asset = AVURLAsset(url: url)
  return try blocking {
    let items = try await asset.load(.metadata)
    for item in items where item.identifier == .quickTimeMetadataContentIdentifier {
      if let s = try await item.load(.stringValue) { return s }
    }
    return nil
  }
}

struct VideoMeta {
  var durationMs: Int = 0
  var width = 0
  var height = 0
  var fps = 0.0
  var codec = ""
  var audioCodec: String? = nil
  var hasAudio = false
  var hdr = false
  var bitDepth = 8
}

/// AVFoundation open/decode failures mean "this container/codec is not supported on macOS".
func loadVideoMeta(_ asset: AVURLAsset) throws -> VideoMeta {
  do { return try loadVideoMetaRaw(asset) } catch let e as HelperError { throw e } catch {
    throw HelperError("unsupported", (error as NSError).localizedDescription)
  }
}

func loadVideoMetaRaw(_ asset: AVURLAsset) throws -> VideoMeta {
  try blocking {
    var m = VideoMeta()
    let duration = try await asset.load(.duration)
    m.durationMs = duration.isNumeric ? Int((CMTimeGetSeconds(duration) * 1000).rounded()) : 0
    guard let v = try await asset.loadTracks(withMediaType: .video).first else {
      throw HelperError("unsupported", "no video track")
    }
    let (size, t, fps, fds) = try await v.load(.naturalSize, .preferredTransform, .nominalFrameRate, .formatDescriptions)
    let r = CGRect(origin: .zero, size: size).applying(t)
    m.width = Int(abs(r.width).rounded())
    m.height = Int(abs(r.height).rounded())
    m.fps = Double(fps)
    if let fd = fds.first {
      m.codec = fourCC(CMFormatDescriptionGetMediaSubType(fd))
      let ext = CMFormatDescriptionGetExtensions(fd) as? [CFString: Any] ?? [:]
      if let tf = ext[kCMFormatDescriptionExtension_TransferFunction] as? String {
        m.hdr = tf == (kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG as String)
          || tf == (kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ as String)
      }
      if let d = ext[kCMFormatDescriptionExtension_Depth] as? NSNumber { m.bitDepth = d.intValue >= 30 ? 10 : 8 }
    }
    if let a = try await asset.loadTracks(withMediaType: .audio).first {
      m.hasAudio = true
      if let afd = try await a.load(.formatDescriptions).first {
        let sub = CMFormatDescriptionGetMediaSubType(afd)
        m.audioCodec = sub == kAudioFormatMPEG4AAC || sub == kAudioFormatMPEG4AAC_HE || sub == kAudioFormatMPEG4AAC_HE_V2
          ? "aac" : fourCC(sub)
      }
    }
    return m
  }
}

func playable(_ m: VideoMeta, ext: String) -> String {
  guard chromiumContainers.contains(ext), chromiumVideo.contains(m.codec) else { return "proxy" }
  if let a = m.audioCodec, !chromiumAudio.contains(a) { return "proxy" }
  return "native"
}

func opVideo(_ a: Args) throws -> Result {
  let url = try fileURL(try a.str("path"))
  let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: false])
  let m = try loadVideoMeta(asset)
  var r: Result = [
    "durationMs": m.durationMs, "width": m.width, "height": m.height, "fps": m.fps, "codec": m.codec,
    "audioCodec": m.audioCodec ?? NSNull(), "hasAudio": m.hasAudio, "hdr": m.hdr, "bitDepth": m.bitDepth,
    "playable": playable(m, ext: url.pathExtension.lowercased()),
    "playableInChromium": playable(m, ext: url.pathExtension.lowercased()) == "native"
  ]
  guard let out = a.optStr("out") else { return r }
  let edge = max(64, min(a.optInt("maxPixel") ?? 1280, maxFullEdge))
  let secs = a.optDouble("atSeconds") ?? min(1.0, Double(m.durationMs) / 1000 * 0.1)
  let gen = AVAssetImageGenerator(asset: asset)
  gen.appliesPreferredTrackTransform = true
  gen.maximumSize = CGSize(width: edge, height: edge)
  gen.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
  gen.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
  let when = CMTime(seconds: max(0, min(secs, Double(m.durationMs) / 1000 - 0.05)), preferredTimescale: 600)
  let frame: CGImage
  do {
    frame = try blocking {
      do {
        return try await gen.image(at: when).image
      } catch {
        return try await gen.image(at: .zero).image
      }
    }
  } catch {
    throw HelperError("unsupported", "poster: \((error as NSError).localizedDescription)")
  }
  let fmt = OutFormat(rawValue: a.optStr("format") ?? "jpeg") ?? .jpeg
  let cg = try renderCG(CIImage(cgImage: frame), flatten: false, sixteen: false)
  r["path"] = out
  r["bytes"] = try writeOut(cg, fmt, out, quality: a.optDouble("quality") ?? 0.88)
  r["outWidth"] = cg.width
  r["outHeight"] = cg.height
  return r
}

// MARK: - Transcode

let exportsLock = NSLock()
nonisolated(unsafe) var exports: [Int: AVAssetExportSession] = [:]

func cancelTranscode(_ target: Int) -> Bool {
  exportsLock.lock()
  let s = exports[target]
  exportsLock.unlock()
  s?.cancelExport()
  return s != nil
}

/// H.264/AAC MP4 proxy that Chromium plays everywhere (HEVC/ProRes/DV/MJPEG/MPEG-2 sources).
func opTranscode(_ id: Int, _ a: Args) throws -> Result {
  let url = try fileURL(try a.str("path"))
  let out = URL(fileURLWithPath: try a.str("out"))
  let preset: String
  switch a.optStr("preset") ?? "1080p" {
  case "720p": preset = AVAssetExportPreset1280x720
  case "4k": preset = AVAssetExportPreset3840x2160
  default: preset = AVAssetExportPreset1920x1080
  }
  let asset = AVURLAsset(url: url)
  let m = try loadVideoMeta(asset)
  guard let s = AVAssetExportSession(asset: asset, presetName: preset) else {
    throw HelperError("unsupported", "cannot export this video")
  }
  try? FileManager.default.removeItem(at: out)
  s.outputURL = out
  s.outputFileType = .mp4
  s.shouldOptimizeForNetworkUse = true
  exportsLock.lock()
  exports[id] = s
  exportsLock.unlock()
  defer {
    exportsLock.lock()
    exports[id] = nil
    exportsLock.unlock()
  }
  let done = DispatchSemaphore(value: 0)
  s.exportAsynchronously { done.signal() }
  var last: Float = -1
  while done.wait(timeout: .now() + 0.25) == .timedOut {
    let p = s.progress
    if p - last >= 0.01 {
      last = p
      send(["id": id, "event": "progress", "progress": Double(p)])
    }
  }
  switch s.status {
  case .completed:
    let bytes = ((try? FileManager.default.attributesOfItem(atPath: out.path)[.size]) as? NSNumber)?.intValue ?? 0
    return ["path": out.path, "bytes": bytes, "durationMs": m.durationMs, "codec": "avc1"]
  case .cancelled:
    try? FileManager.default.removeItem(at: out)
    throw HelperError("cancelled", "transcode cancelled")
  default:
    try? FileManager.default.removeItem(at: out)
    throw HelperError("failed", s.error?.localizedDescription ?? "export failed")
  }
}
