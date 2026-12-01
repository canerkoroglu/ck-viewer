// Local authentication for the Hidden photos lock (CK Viewer main process, one-shot requests).
// Electron's Touch ID prompt is biometrics-only; this covers Macs without Touch ID (or a closed lid) and the
// "Use Password" choice with the system's own owner authentication (login password, Touch ID or Apple Watch).

import Foundation
import LocalAuthentication

/// Which owner authentication this Mac offers right now.
func opAuthStatus() throws -> Result {
  let ctx = LAContext()
  var err: NSError?
  let owner = ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err)
  let bio = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
  return ["available": owner, "biometrics": bio, "reason": err?.localizedDescription ?? ""]
}

/// Blocks until the user authenticates (ok) or cancels / fails (codes `cancelled`, `unavailable`, `failed`).
func opAuthenticate(_ args: Args) throws -> Result {
  let reason = try args.str("reason")
  let ctx = LAContext()
  var canErr: NSError?
  guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &canErr) else {
    throw HelperError("unavailable", canErr?.localizedDescription ?? "authentication unavailable")
  }
  let sem = DispatchSemaphore(value: 0)
  let box = Box<Bool>()
  ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
    box.value = ok ? .success(true) : .failure(error ?? HelperError("failed", "authentication failed"))
    sem.signal()
  }
  sem.wait()
  switch box.value! {
  case .success:
    return ["authenticated": true]
  case .failure(let error):
    if let la = error as? LAError {
      switch la.code {
      case .userCancel, .appCancel, .systemCancel, .userFallback:
        throw HelperError("cancelled", la.localizedDescription)
      case .passcodeNotSet, .biometryNotAvailable, .notInteractive:
        throw HelperError("unavailable", la.localizedDescription)
      default:
        throw HelperError("failed", la.localizedDescription)
      }
    }
    throw HelperError("failed", String(describing: error))
  }
}
