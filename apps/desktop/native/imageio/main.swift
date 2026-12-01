// ck-imageio — CK Viewer's macOS decoding helper (ImageIO, CoreImage, AVFoundation, Vision; no third-party code).
//
// Long-running process speaking newline-delimited JSON:
//   stdin   {"id": 1, "op": "render", "args": {...}}
//   stdout  {"id": 1, "ok": true, "result": {...}}  |  {"id": 1, "ok": false, "code": "unsupported", "error": "..."}
//           {"id": 1, "event": "progress", "progress": 0.42}            (transcode only)
// Requests run concurrently on bounded queues (images, video, transcode); responses may arrive out of order.
// Large outputs are written to the `out` path given by the caller; nothing but protocol lines goes to stdout.
// The process exits when stdin closes (parent gone).

import Foundation

let helperVersion = "2"

struct HelperError: Error {
  let code: String
  let message: String
  init(_ code: String, _ message: String) {
    self.code = code
    self.message = message
  }
}

typealias Args = [String: Any]
typealias Result = [String: Any]

extension Dictionary where Key == String, Value == Any {
  func str(_ k: String) throws -> String {
    guard let v = self[k] as? String, !v.isEmpty else { throw HelperError("invalid", "missing string argument '\(k)'") }
    return v
  }
  func optStr(_ k: String) -> String? { self[k] as? String }
  func optInt(_ k: String) -> Int? { (self[k] as? NSNumber)?.intValue }
  func optDouble(_ k: String) -> Double? { (self[k] as? NSNumber)?.doubleValue }
  func optBool(_ k: String) -> Bool? { (self[k] as? NSNumber)?.boolValue }
  func dict(_ k: String) -> Args { (self[k] as? Args) ?? [:] }
}

// MARK: - Output

let outLock = NSLock()
func send(_ obj: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { return }
  data.append(0x0A)
  outLock.lock()
  FileHandle.standardOutput.write(data)
  outLock.unlock()
}

func reply(_ id: Int, _ body: () throws -> Result) {
  do {
    send(["id": id, "ok": true, "result": try body()])
  } catch let e as HelperError {
    send(["id": id, "ok": false, "code": e.code, "error": e.message])
  } catch {
    send(["id": id, "ok": false, "code": "failed", "error": String(describing: error)])
  }
}

// MARK: - Queues

func makeQueue(_ name: String, _ n: Int) -> OperationQueue {
  let q = OperationQueue()
  q.name = name
  q.maxConcurrentOperationCount = n
  q.qualityOfService = .userInitiated
  return q
}

let cores = ProcessInfo.processInfo.activeProcessorCount
let imageQueue = makeQueue("ck.image", max(2, cores / 2))
let videoQueue = makeQueue("ck.video", max(2, cores / 4))
let transcodeQueue = makeQueue("ck.transcode", 1)
let controlQueue = makeQueue("ck.control", 4)

/// Bridges an async AVFoundation call into the (blocking) operation thread that owns the request.
final class Box<T>: @unchecked Sendable { var value: Swift.Result<T, Error>? }
func blocking<T>(_ body: @escaping @Sendable () async throws -> T) throws -> T {
  let sem = DispatchSemaphore(value: 0)
  let box = Box<T>()
  Task.detached {
    do { box.value = .success(try await body()) } catch { box.value = .failure(error) }
    sem.signal()
  }
  sem.wait()
  return try box.value!.get()
}

// MARK: - Dispatch

func handle(_ line: String) {
  guard let data = line.data(using: .utf8),
    let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let id = (obj["id"] as? NSNumber)?.intValue,
    let op = obj["op"] as? String
  else {
    send(["id": -1, "ok": false, "code": "invalid", "error": "malformed request"])
    return
  }
  let args = (obj["args"] as? Args) ?? [:]
  switch op {
  case "ping":
    reply(id) { ["version": helperVersion, "os": ProcessInfo.processInfo.operatingSystemVersionString, "cores": cores] }
  case "types":
    controlQueue.addOperation { reply(id) { try opTypes() } }
  case "info":
    imageQueue.addOperation { reply(id) { try opInfo(args) } }
  case "thumb":
    imageQueue.addOperation { reply(id) { try opThumb(args) } }
  case "render":
    imageQueue.addOperation { reply(id) { try opRender(args) } }
  case "liveId":
    imageQueue.addOperation { reply(id) { try opLiveId(args) } }
  case "faces":
    imageQueue.addOperation { reply(id) { try opFaces(args) } }
  case "video":
    videoQueue.addOperation { reply(id) { try opVideo(args) } }
  case "transcode":
    transcodeQueue.addOperation { reply(id) { try opTranscode(id, args) } }
  case "authStatus":
    controlQueue.addOperation { reply(id) { try opAuthStatus() } }
  case "authenticate":
    controlQueue.addOperation { reply(id) { try opAuthenticate(args) } }
  case "cancel":
    reply(id) { ["cancelled": cancelTranscode(args.optInt("target") ?? -1)] }
  default:
    send(["id": id, "ok": false, "code": "invalid", "error": "unknown op \(op)"])
  }
}

setvbuf(stdout, nil, _IONBF, 0)
signal(SIGPIPE, SIG_IGN)
while let line = readLine(strippingNewline: true) {
  if line.isEmpty { continue }
  handle(line)
}
// stdin closed: finish what was asked (the client may be a one-shot pipe), then exit.
for q in [controlQueue, imageQueue, videoQueue, transcodeQueue] { q.waitUntilAllOperationsAreFinished() }
exit(0)
