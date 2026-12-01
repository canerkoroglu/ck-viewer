/** Hidden photos lock: lock screen in the Hidden collection and Settings › Privacy. */
export const privacy = {
  groupTitle: 'Hidden Photos',
  lockHidden: 'Lock hidden photos',
  lockHiddenDescTouchId: 'Opening Hidden asks for Touch ID (or your Mac’s password). It locks again when you leave it, lock the screen or the Mac sleeps.',
  lockHiddenDesc: 'Opening Hidden asks for your Mac’s login password. It locks again when you leave it, lock the screen or the Mac sleeps.',
  unavailable: 'This Mac has no login password or Touch ID to lock with.',
  lockedTitle: 'Hidden photos are locked',
  lockedBody: 'Unlock to see your hidden photos. They also stay out of searches, albums and the map until then.',
  unlockTouchId: 'Unlock with Touch ID',
  unlock: 'Unlock',
  usePassword: 'Use password instead',
  notAuthenticated: 'Not unlocked: authentication was cancelled or failed.'
} as const
