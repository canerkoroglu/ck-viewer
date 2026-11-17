/** Stacks (BRW-12): RAW+JPEG pairs, bursts and manual stacks — badge, status-bar menu, photo menu, settings. */
export const stacks = {
  kind: {
    raw_jpeg: 'RAW + JPEG',
    burst: 'Burst',
    manual: 'Stack'
  },
  badge: {
    title: '{label} · {count, number} photos — {open, select, true {collapse} other {expand}} (G)',
    aria: '{label} stack of {count, number}, {open, select, true {collapse} other {expand}}',
    rawJpeg: 'RAW+JPG'
  },
  menu: {
    showBoth: 'Show Both RAW and JPEG (All Stack Members)',
    expandAll: 'Expand All Stacks in View',
    collapseAll: 'Collapse All Stacks in View',
    summary: '{rawJpeg, number} RAW+JPEG pairs · {burst, number} bursts · {manual, number} manual',
    settings: 'Stack Settings…',
    button: 'Stacks (RAW+JPEG, bursts)',
    collapse: 'Collapse Stack',
    expand: 'Expand Stack',
    open: 'Open Stack',
    cull: 'Cull This Stack…',
    setCover: 'Set as Stack Cover',
    remove: 'Remove from Stack',
    unstack: 'Unstack',
    stack: 'Stack',
    stackMany: 'Stack {count, number} Photos'
  },
  navSettings: 'Settings',
  selectTwo: 'Select at least two photos to stack',
  settings: {
    title: 'Stacks',
    rescanned: '{count, plural, one {# stack} other {# stacks}}',
    finding: 'Finding…',
    findNow: 'Find stacks now',
    collapse: 'Collapse stacks in the grid',
    collapseHint:
      'One tile per stack (the cover). Off shows both RAW and JPEG and every burst frame. Rating, flags and actions on a collapsed tile apply to the cover only — expand the stack (click its badge or press G) to act on each photo.',
    collapseToggle: 'Collapse stacks',
    rawJpeg: 'Stack RAW+JPEG pairs',
    rawJpegHint: 'A RAW and a JPEG/HEIC with the same name in the same folder become one stack. Each file keeps its own rating (Lightroom-compatible).',
    bursts: 'Stack bursts',
    burstsHint:
      'Consecutive, similar shots from the same camera (or an iPhone burst). The sharpest shot — by face and eye focus when faces were found — is the cover.',
    burstGap: 'Burst gap',
    burstGapHint: 'Maximum time between two frames of a burst.',
    seconds: '{n, number} s',
    inLibrary: 'In this library',
    inLibraryValue: '{rawJpeg, number} RAW+JPEG · {burst, number} bursts · {manual, number} manual',
    cover: 'RAW+JPEG cover',
    coverJpeg: 'JPEG / HEIC',
    coverJpegHint: 'The camera rendering: fast to show, matches what you saw on the camera.',
    coverRaw: 'RAW',
    coverRawHint: 'The raw file (decoded from sensor data where supported).'
  }
} as const
