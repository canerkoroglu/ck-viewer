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
    stackMany: 'Stack {count, number} Photos',
    pickBest: 'Pick Best Shots…',
    pickBestAll: 'Pick Best Shots in All Bursts…'
  },
  best: {
    badge: 'Best',
    aria: 'Suggested best shot',
    title: 'Suggested best shot: {reasons}',
    separator: ', ',
    reason: {
      sharpest: 'sharpest',
      eyesOpen: 'eyes open',
      faceQuality: 'best face',
      exposure: 'best exposure',
      steady: 'least motion blur',
      overall: 'best overall balance'
    }
  },
  pick: {
    noneInSelection: 'No bursts in the selection',
    unscored: 'The best shots are still being measured — try again in a moment',
    confirm: 'Pick the best shot in {count, plural, one {# burst} other {# bursts}}?',
    covers:
      '{count, plural, =0 {Every cover is already the best shot.} one {# cover will change to the best shot.} other {# covers will change to the best shot.}}',
    skipped: '{count, plural, one {# burst keeps the cover you chose.} other {# bursts keep the covers you chose.}}',
    unscoredDetail: '{count, plural, one {# burst is not scored yet and is left alone.} other {# bursts are not scored yet and are left alone.}}',
    rejects:
      '“Reject Others” also marks {count, plural, one {# unflagged frame} other {# unflagged frames}} as rejected (picks are kept). Undo reverts everything.',
    setCovers: 'Set Covers',
    rejectOthers: 'Set Covers and Reject Others'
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
    burstsHint: 'Consecutive, similar shots from the same camera (or an iPhone burst). The suggested best shot (see Best shots below) is the cover.',
    burstGap: 'Burst gap',
    burstGapHint: 'Maximum time between two frames of a burst.',
    seconds: '{n, number} s',
    inLibrary: 'In this library',
    inLibraryValue: '{rawJpeg, number} RAW+JPEG · {burst, number} bursts · {manual, number} manual',
    cover: 'RAW+JPEG cover',
    coverJpeg: 'JPEG / HEIC',
    coverJpegHint: 'The camera rendering: fast to show, matches what you saw on the camera.',
    coverRaw: 'RAW',
    coverRawHint: 'The raw file (decoded from sensor data where supported).',
    best: 'Best shots',
    bestAsCover: 'Use best shot as burst cover automatically',
    bestAsCoverHint:
      'Each burst frame is scored on subject sharpness (faces when people are in it), open eyes, face quality, exposure and motion blur, measured on this Mac. Off: the sharpest frame is the cover. A cover you set yourself is never replaced.',
    pickBest: 'Pick best shots…',
    pickBestHint: 'Make every burst’s best shot its cover now, and optionally reject the other frames.'
  }
} as const
