// Vision face signals for burst best-shot scoring: face capture quality and eye openness.
//
// `faces` {path}: the image is read as stored (the caller passes its already oriented analysis image), faces are
// detected with landmarks (VNDetectFaceLandmarksRequest), then rated by VNDetectFaceCaptureQualityRequest on the same
// observations. Per face: box normalised with a top-left origin, faceCaptureQuality 0–1, and for each eye the height /
// width of its landmark contour in image pixels (≈ 0.3 open, ≈ 0.1 closed; the caller maps it to openness).

import CoreGraphics
import Foundation
import ImageIO
import Vision

/// Height / width of an eye contour in image pixels; nil when the region is missing or degenerate.
func eyeRatio(_ region: VNFaceLandmarkRegion2D?, _ size: CGSize) -> Double? {
  guard let region, region.pointCount >= 4 else { return nil }
  let pts = region.pointsInImage(imageSize: size)
  var minX = CGFloat.infinity, maxX = -CGFloat.infinity, minY = CGFloat.infinity, maxY = -CGFloat.infinity
  for p in pts {
    minX = min(minX, p.x)
    maxX = max(maxX, p.x)
    minY = min(minY, p.y)
    maxY = max(maxY, p.y)
  }
  let w = maxX - minX
  guard w > 0.5 else { return nil }
  return Double((maxY - minY) / w)
}

func opFaces(_ args: Args) throws -> Result {
  let url = try fileURL(try args.str("path"))
  let src = try openSource(url)
  guard let image = CGImageSourceCreateImageAtIndex(src, CGImageSourceGetPrimaryImageIndex(src), nil) else {
    throw HelperError("unsupported", "cannot decode image")
  }
  let size = CGSize(width: image.width, height: image.height)
  let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
  let landmarks = VNDetectFaceLandmarksRequest()
  do { try handler.perform([landmarks]) } catch { throw HelperError("failed", "face landmarks: \(error.localizedDescription)") }
  let faces = landmarks.results ?? []
  var quality: [UUID: Double] = [:]
  if !faces.isEmpty {
    let q = VNDetectFaceCaptureQualityRequest()
    q.inputFaceObservations = faces
    // Capture quality is optional: faces still count with their landmarks when it fails.
    if (try? handler.perform([q])) != nil {
      for (i, o) in (q.results ?? []).enumerated() {
        guard let v = o.faceCaptureQuality else { continue }
        // Results follow the input order; the uuid is kept by Vision but match by index when it is not.
        let key = faces.first(where: { $0.uuid == o.uuid })?.uuid ?? (i < faces.count ? faces[i].uuid : o.uuid)
        quality[key] = Double(v)
      }
    }
  }
  let out: [[String: Any]] = faces.map { f in
    let b = f.boundingBox
    var face: [String: Any] = [
      "x": Double(b.origin.x), "y": Double(1 - b.origin.y - b.height), "w": Double(b.width), "h": Double(b.height),
      "quality": quality[f.uuid].map { $0 as Any } ?? NSNull(),
    ]
    face["leftEye"] = eyeRatio(f.landmarks?.leftEye, size).map { $0 as Any } ?? NSNull()
    face["rightEye"] = eyeRatio(f.landmarks?.rightEye, size).map { $0 as Any } ?? NSNull()
    return face
  }
  return ["faces": out, "width": image.width, "height": image.height]
}
