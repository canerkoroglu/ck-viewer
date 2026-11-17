/** Pick/reject culling mode (BRW-12): view, header, finishing screen, focus strip, key hints, photo menu. */
export const cull = {
  sidebarSection: 'Culling',
  sidebarItem: 'Pick & Reject',
  navStack: 'Culling stack',
  picks: 'Picks',
  header: {
    back: 'Back to the grid (Esc)',
    progress: '{reviewed, number} of {total, number} reviewed',
    picks: '{count, plural, other {# picks}}',
    rejects: '{count, plural, other {# rejects}}',
    onlyUnreviewed: 'Only unreviewed',
    autoAdvance: 'Auto-advance',
    finish: 'Finish…'
  },
  empty: {
    title: 'Nothing to cull',
    body: 'This view has no photos. Pick a folder, album or search first.'
  },
  position: '{index, number} / {total, number}',
  finish: {
    paused: 'Culling paused',
    allReviewed: 'All photos reviewed',
    reviewed: 'Reviewed',
    reviewedValue: '{reviewed, number} of {total, number}',
    picks: 'Picks',
    rejects: 'Rejects',
    skipped: 'Skipped',
    showPicks: 'Show picks',
    trashRejects: 'Trash rejects…',
    review: 'Review {count, number} unreviewed',
    keepCulling: 'Keep culling',
    startOver: 'Start over',
    note: 'Flags are saved as you go. "Trash rejects" also moves the RAW (or JPEG) partner of a rejected RAW+JPEG pair; you confirm before anything moves.'
  },
  focus: {
    barHint: 'Focus (Laplacian sharpness)',
    percent: '{value, number, ::percent}',
    sharpness: 'Sharpness',
    faces: 'Faces',
    checking: 'Checking faces…',
    noFaces: 'No faces — judge by the image sharpness.',
    level: {
      none: 'not measured yet',
      blurry: 'looks blurry',
      whole: 'whole image'
    }
  },
  keys: {
    pick: 'Pick',
    reject: 'Reject',
    skip: 'Skip',
    back: 'Back',
    rate: 'Rate',
    zoom: '100 %',
    unflag: 'Unflag',
    undo: 'Undo'
  },
  stage: {
    mark: {
      pick: 'Pick',
      reject: 'Reject',
      skip: 'Skipped'
    },
    zoomHint: 'Click to zoom to 100 % here (Z)',
    video: 'Video',
    zoomed: '100 %',
    stackHint: 'Review every photo of this stack',
    cullStack: '{label} · {count, number} — Cull this stack'
  },
  menu: {
    start: 'Cull These…',
    startMany: 'Cull These {count, number} Photos…'
  },
  toast: {
    noRejects: 'No rejects to move to the Trash',
    trashed: 'Moved {trashed, number} to Trash{failed, plural, =0 {} other { (# failed)}}'
  }
} as const
