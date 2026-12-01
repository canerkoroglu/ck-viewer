import { z } from 'zod'
import { def } from './def'

/**
 * Hidden photos lock (Settings › Privacy): with `privacy.lockHidden` on, the Hidden collection and any query that
 * would include hidden photos stay closed until the user authenticates (Touch ID, or the Mac's login password).
 * Core enforces it; only main can unlock (after the system authentication) or switch the lock on/off. The renderer
 * can only read the state and lock again.
 */
export interface HiddenLockDTO {
  /** The lock is switched on for this catalog. */
  enabled: boolean
  /** Hidden photos can be shown now (lock off, or unlocked this session). */
  open: boolean
}

export const privacyMethods = {
  'privacy.hiddenLock': def<HiddenLockDTO>()(z.object({}).strict()),
  /** Close the Hidden collection again (leaving it, or the lock button). Never needs authentication. */
  'privacy.relock': def<HiddenLockDTO>()(z.object({}).strict())
}
