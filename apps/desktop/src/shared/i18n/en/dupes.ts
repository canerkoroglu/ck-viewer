/** Duplicates (AI-02): view, group cards, actions, settings. */
export const dupes = {
  title: 'Duplicates',
  sidebarSection: 'Cleanup',
  scanNow: 'Scan Now',
  scanning: 'Scanning…',
  notDuplicates: 'Not Duplicates',
  mergeMetadata: 'Merge Metadata',
  keepBestTrashOthers: 'Keep Best, Trash Others',
  kind: {
    exact: 'Exact copies',
    size: 'Same size',
    content: 'Visual duplicates',
    near: 'Similar shots'
  },
  hint: {
    exact: 'Byte-identical files (BLAKE3 content hash).',
    size: 'Same file size and pixel dimensions; content not verified yet or different.',
    content: 'Same picture at another size or compression (perceptual hash + colour).',
    near: 'Shots taken moments apart that look almost the same (AI image embeddings).',
    all: 'Review each group; the best copy (highest resolution, largest file, most metadata, oldest) is picked as keeper.'
  },
  toast: {
    nothingToTrash: 'Nothing to move to the Trash — every photo is a keeper',
    trashed:
      '{trashed, plural, one {Moved # copy} other {Moved # copies}} to Trash, kept the best of {groups, plural, one {the group} other {# groups}}{failed, plural, =0 {} other { — # failed}}',
    nothingToMerge: 'Nothing to merge',
    merged: 'Merged metadata into {count, plural, one {# keeper} other {# keepers}}',
    notDuplicates: '{count, plural, one {Marked as not duplicates} other {# groups marked as not duplicates}}',
    scanned: '{count, plural, one {# duplicate group} other {# duplicate groups}} found'
  },
  view: {
    tabAll: 'All',
    /** Tab label with its group count, e.g. "Exact copies 12". */
    tabCount: '{label} {count, number}',
    hashingHint: 'Exact copies show as “Same size” until hashed',
    hashing: 'Hashing {count, number} files…',
    indexingHint: 'Similar shots need image embeddings',
    indexing: 'Indexing {count, number} photos…',
    scannedAt: 'Scanned {time}',
    scope: 'Duplicates of {count, plural, one {# selected photo} other {# selected photos}}',
    showAll: 'Show all duplicates',
    canFree: 'Up to {size} can be freed.',
    forSelected: 'For {count, plural, one {# selected group} other {# selected groups}}:',
    forAll: 'For all {count, plural, one {# group} other {# groups}}:',
    clearSelection: 'Clear selection',
    selectLoaded: 'Select loaded',
    looking: 'Looking for duplicates…',
    none: 'No duplicates found',
    scanAgain: 'Scan Again',
    noneOfSelection: 'None of the selected photos has a duplicate in the library.',
    noneBody: 'Exact copies, same-size files, resized or re-encoded copies and similar shots appear here as soon as they are found.',
    more: '{count, number} more'
  },
  card: {
    fact: {
      dim: 'Dimensions',
      size: 'File size',
      fmt: 'Format',
      taken: 'Taken',
      mtime: 'Modified',
      folder: 'Folder',
      name: 'Name',
      rating: 'Rating',
      flags: 'Label / flag',
      meta: 'Tags / albums',
      sidecar: 'XMP sidecar'
    },
    pick: 'Pick',
    reject: 'Reject',
    yes: 'Yes',
    no: 'No',
    openHint: 'Double-click to show the group in the grid',
    keeper: 'Keeper',
    bestKeep: 'Best · keep',
    offline: 'Offline',
    similar: '{value, number, ::percent} similar',
    identicalLook: 'identical look',
    bitsApart: '{count, plural, other {# bits apart}}',
    keptWhenResolving: 'Kept when resolving',
    keepThisOne: 'Keep this one instead',
    select: 'Select group',
    score: '{value, number, ::percent}',
    summary: '{count, plural, one {# photo} other {# photos}} · {size} · frees {freed}',
    showInGrid: 'Show in Grid',
    notDuplicatesHint: "These are different photos; don''t propose them again",
    mergeHint: 'Copy rating, label, flags, favorite, tags and albums onto the keeper (catalog only, undoable)'
  },
  inspector: {
    hasDuplicates: 'Has possible duplicates',
    review: 'Review'
  },
  menu: {
    ofSelection: 'Find Duplicates of Selection',
    ofPhoto: 'Find Duplicates of This Photo'
  },
  settings: {
    autoScan: 'Find duplicates automatically',
    autoScanHint: 'Rescans in the background when new photos are hashed, thumbnailed or indexed. Nothing is deleted without you.',
    tolerance: 'Visual duplicate tolerance',
    toleranceHint: 'How different (in perceptual-hash bits of 64) a resized or re-encoded copy may look. Higher finds more, with more false matches.',
    bits: '{count, plural, other {# bits}}',
    similarity: 'Similar shots: similarity',
    similarityAria: 'Similar shots similarity',
    similarityHint: 'AI image-embedding similarity for burst / near-identical shots (needs semantic search).',
    similarityValue: '{value, number, ::percent .0}',
    window: 'Similar shots: time window',
    windowAria: 'Similar shots time window',
    windowHint: 'Only photos taken within this time of each other count as similar shots.',
    minutes: '{n, number} min',
    hours: '{n, number} h',
    scan: 'Scan now',
    scanHint: 'Run a full duplicate scan of the library.'
  }
} as const
