/** Core text outside the LLM / importer / geo / search areas (jobs, undo labels, RPC errors, summaries). */
export const coreLibrary = {
  /** Job center labels (scheduler tasks and external jobs). */
  jobs: {
    cancelled: 'Cancelled',
    cannotCancel: "{label} can''t be cancelled",
    noSuchJob: 'No such job',
    readingMetadata: 'Reading metadata',
    generatingThumbnails: 'Generating thumbnails',
    upgradingPreviews: 'Upgrading RAW, HEIC and video previews',
    measuringExposure: 'Measuring exposure',
    findingStacks: 'Finding stacks',
    scoringBursts: 'Finding the best shot in bursts',
    findingDuplicates: 'Finding duplicates',
    hashingDuplicates: 'Hashing files for duplicates',
    findingEvents: 'Finding events & trips',
    detectingFaces: 'Detecting faces',
    improvingFaces: 'Improving face recognition',
    encryptingFaces: 'Encrypting face data',
    decryptingFaces: 'Decrypting face data',
    writingXmp: 'Writing XMP sidecars',
    preparingExport: 'Preparing export…',
    exporting: 'Exporting {count, plural, one {# photo} other {# photos}}'
  },
  catalog: {
    schemaNewer: 'Catalog schema v{current} is newer than this app (v{latest}). Use a newer version.',
    sourceUnavailable: 'Source {kind} not available',
    queryExpired: 'This view expired; open it again',
    unknownSetting: 'Unknown setting {key}',
    invalidSetting: 'Invalid value for {key}'
  },
  library: {
    rootNotFound: 'Library folder not found',
    rootOffline: 'Library folder is not connected',
    fileMissing: 'File is missing',
    fileTokenExpired: 'File access token expired; choose it again',
    folderTokenExpired: 'Folder access token expired; choose it again',
    notAFile: 'Not a file',
    notAFolder: 'Not a folder',
    alreadyRoot: '{path} is already a library folder',
    insideRoot: 'Already inside library folder {path}',
    containsRoot: 'Contains library folder {path}; remove it first or choose another folder',
    rootFound: 'Found library folder “{name}” at {path}'
  },
  photo: {
    notFound: 'Photo not found',
    idNotFound: 'Photo {id} not found',
    catalogCopy: 'Catalog copy',
    rateUndo: 'Rate {photos} {rating}★',
    rated: 'Rated {photos} {stars}',
    labelUndo: 'Label {photos}',
    labeled: 'Labeled {photos} {label}',
    clearedLabel: 'Cleared label on {photos}',
    flagUndo: 'Flag {photos}',
    picked: 'Picked {photos}',
    rejected: 'Rejected {photos}',
    unflagged: 'Unflagged {photos}',
    toggleFavoriteUndo: 'Toggle favorite',
    addedToFavorites: 'Added {photos} to favorites',
    removedFromFavorites: 'Removed {photos} from favorites',
    hideUndo: 'Hide',
    unhideUndo: 'Unhide',
    hid: 'Hid {photos}',
    unhid: 'Unhid {photos}',
    rotateUndo: 'Rotate {photos}',
    rotatedRight: 'Rotated {photos} right',
    rotatedLeft: 'Rotated {photos} left',
    rotated180: 'Rotated {photos} 180°',
    rotationReset: 'Reset rotation of {photos}',
    rotateNone: 'Videos are not rotated',
    editFieldUndo: 'Edit {field} of {photos}',
    updatedFields: 'Updated {fields} of {photos}',
    noFields: 'nothing',
    fieldSeparator: ', ',
    fields: {
      title: 'title',
      caption: 'caption',
      creator: 'creator',
      copyright: 'copyright'
    },
    /** Color label names inside result labels (“Labeled 3 photos red”). */
    colors: {
      red: 'red',
      yellow: 'yellow',
      green: 'green',
      blue: 'blue',
      purple: 'purple'
    },
    /** Event details (“Shows”) edits. */
    eventDetails: {
      editUndo: 'Edit event details of {photos}',
      updated: 'Updated event details of {photos}',
      unchanged: 'Event details unchanged',
      noEvent: 'The photo belongs to no event',
      nothingToCopy: 'The photo has no event details to copy',
      applyUndo: 'Apply event details to {photos}',
      applied: 'Applied event details to {photos} of the event'
    }
  },
  ingest: {
    folderExpired: 'The chosen folder is no longer available: choose it again.',
    sessionExpired: 'This import has expired: open Import from Card or Folder again.',
    sourceNotFolder: 'The source is not a folder.',
    destOverlapsSource: 'The destination can’t be on the card or folder you are importing from.',
    backupOverlapsDest: 'The backup folder must be separate from the destination.',
    destProtected: 'Photos can’t be copied into an Apple Photos or Aperture library.',
    noDest: 'Choose a destination folder first.',
    running: 'An import is already running.',
    reading: 'Reading {count, plural, one {# file} other {# files}} on the card',
    preparing: 'Preparing import',
    copying: 'Importing {count, plural, one {# file} other {# files}}',
    sizeMismatch: 'The copy is incomplete (size differs from the original).',
    backupFailed: 'Backup copy failed: {error}',
    settingReadOnly: 'This setting is changed by the import itself.'
  },
  privacy: {
    hiddenLocked: 'Hidden photos are locked. Unlock them with Touch ID or your password.',
    lockNeedsAuth: 'The Hidden photos lock can only be changed after authenticating.'
  },
  labels: {
    notFound: 'Label not found',
    exists: 'A label named “{name}” already exists',
    assignUndo: 'Label {photos}',
    unassignUndo: 'Unlabel {photos}',
    assigned: 'Labeled {photos} “{name}”',
    unassigned: 'Removed “{name}” from {photos}'
  },
  xmp: {
    keptCatalog: 'Kept CK values for {photos}',
    usedFile: 'Used file values for {photos}',
    mergedKeywords: 'Merged keywords of {photos}',
    usingEmbedded: 'Using the embedded value',
    reverted: 'Reverted metadata of {photos}',
    revertSkipped: '{photos} kept fields another app changed since',
    revertUnavailable: '{photos} had nothing to revert or are offline / read-only',
    summarySeparator: ' · ',
    fileNotFound: 'File {id} not found'
  },
  stacks: {
    stacked: 'Stacked {photos}',
    unstacked: 'Unstacked {count, plural, one {# stack} other {# stacks}}',
    removedFrom: 'Removed {photos} from {count, plural, one {stack} other {stacks}}',
    notInStack: 'Not in a stack',
    setCover: 'Set stack cover',
    selectTwo: 'Select at least two photos to stack',
    notFound: 'Stack not found',
    pickedBest: 'Best shot set as cover in {count, plural, one {# burst} other {# bursts}}',
    pickedBestRejected:
      'Best shot picked in {count, plural, one {# burst} other {# bursts}} · {rejected, plural, =0 {no other frames rejected} one {# other frame rejected} other {# other frames rejected}}',
    pickBestNothing: 'Nothing to change: the best shots are already the covers',
    kinds: {
      raw_jpeg: 'RAW + JPEG',
      burst: 'Burst',
      manual: 'Stack'
    },
    sourceLabel: '{kind} · {photos}'
  },
  dupes: {
    notDuplicatesUndo: '{count, plural, =1 {Not Duplicates} other {Not Duplicates (# groups)}}',
    mergeIntoKeeperUndo: 'Merge Metadata into Keeper',
    mergeIntoKeepersUndo: 'Merge Metadata into {count, number} Keepers',
    notInGroup: 'Photo is not in this duplicate group',
    groupNotFound: 'Duplicate group not found',
    kinds: {
      exact: 'Exact copies',
      size: 'Same size',
      content: 'Visual duplicates',
      near: 'Similar shots'
    },
    sourceLabel: '{kind} ({count, number})'
  },
  tags: {
    notFound: 'Tag not found',
    idNotFound: 'Tag {id} not found',
    nameEmpty: 'Tag name is empty',
    pathEmpty: 'Tag path is empty',
    existsHere: 'A tag named “{name}” already exists here',
    existsThere: 'A tag named “{name}” already exists there',
    moveIntoSelf: 'A tag cannot be moved into itself',
    mergeIntoChild: 'Cannot merge a tag into its own child',
    createUndo: 'Create tag {path}',
    renameUndo: 'Rename tag “{name}”',
    editUndo: 'Edit tag “{name}”',
    moveUndo: 'Move tag “{name}”',
    mergeUndo: 'Merge {count, plural, =1 {tag} other {# tags}} into “{name}”',
    deleteUndo: '{count, plural, =1 {Delete tag “{name}”} other {Delete # tags}}',
    nothingToTag: 'Nothing to tag',
    nothingSelected: 'Nothing selected',
    tagUndo: 'Tag {photos}',
    tagged: 'Tagged {photos} with {count, plural, =1 {“{name}”} other {# tags}}',
    removeUndo: 'Remove tags from {photos}',
    removed: 'Removed {count, plural, =1 {“{name}”} other {# tags}} from {photos}',
    noSuggestions: 'No suggestions',
    acceptUndo: 'Accept suggestions',
    rejectUndo: 'Reject suggestions',
    accepted: 'Accepted {count, plural, one {# suggestion} other {# suggestions}}',
    rejected: 'Rejected {count, plural, one {# suggestion} other {# suggestions}}'
  },
  albums: {
    notFound: 'Album not found',
    nestOnlyInFolders: 'Albums can only be nested inside album folders',
    nameEmpty: 'Album name is empty',
    folderIntoSelf: 'A folder cannot be moved into itself',
    addOnlyToAlbums: 'Photos can only be added to albums, not folders',
    foldersNoCover: 'Folders have no cover',
    createUndo: 'Create {kind, select, folder {folder} other {album}} “{name}”',
    renameUndo: 'Rename “{name}”',
    moveUndo: 'Move “{name}”',
    deleteUndo: 'Delete “{name}”',
    deleted: 'Deleted {kind, select, folder {folder} other {album}} “{name}”',
    addUndo: 'Add to “{name}”',
    added: 'Added {photos} to “{name}”',
    alreadyIn: 'Already in “{name}”',
    removeUndo: 'Remove from “{name}”',
    removed: 'Removed {photos} from “{name}”',
    reorderUndo: 'Reorder “{name}”'
  },
  smart: {
    notFound: 'Smart album not found',
    onlyInFolders: 'Smart albums can only be placed in album folders',
    viewNotExpressible:
      'The current view (similar / semantic / cluster / duplicate group / selection) cannot be expressed as rules; only filters and search terms were kept.',
    createUndo: 'Create smart album “{name}”',
    editUndo: 'Edit smart album “{name}”',
    duplicateUndo: 'Duplicate “{name}”',
    deleteUndo: 'Delete smart album “{name}”',
    deleted: 'Deleted smart album “{name}”',
    copyName: '{name} copy'
  },
  dates: {
    adjustUndo: 'Adjust date of {photos}',
    setDate: 'Set date of {photos}',
    shifted: 'Shifted {delta}: {photos}',
    clearedZone: 'Cleared the time zone of {photos}',
    setZone: 'Set time zone {zone} on {photos}',
    days: '{count}d',
    hours: '{count}h',
    minutes: '{count}m'
  },
  faces: {
    disabled: 'Face recognition is turned off',
    hqDownloadFailed: 'High-accuracy face model download failed: {error}',
    unknownPerson: 'Unknown person',
    personNotFound: 'Person not found',
    groupNotFound: 'Group not found',
    personFallback: 'person',
    moveUndo: 'Move faces',
    newPersonUndo: 'New person “{name}”',
    confirmUndo: 'Confirm faces',
    notThisPersonUndo: 'Not this person',
    ignoreUndo: 'Ignore faces',
    unignoreUndo: 'Unignore faces',
    acceptUndo: 'Accept suggestions',
    nameUndo: 'Name “{name}”',
    mergeUndo: 'Merge into “{name}”',
    deleteUndo: 'Delete “{name}”',
    renameUndo: 'Rename “{name}”',
    editUndo: 'Edit person',
    mergeGroupsUndo: 'Merge groups',
    addUndo: 'Add to “{name}”',
    notSamePersonUndo: 'Not the same person'
  },
  fileops: {
    nameInUse: 'Name already in use',
    alreadyExists: '{name} already exists',
    unknownToken: "Unknown token '{'{token}'}'",
    seqWidth: "'{'seq:N'}' needs a width from 1 to 9",
    unbalancedBraces: 'Unbalanced braces in template',
    templateEmpty: 'Template is empty',
    busy: 'Another file operation is running',
    nothingToRename: 'Nothing to rename',
    nothingToRedo: 'Nothing to redo',
    renameLabel: 'Rename {count, plural, one {# file} other {# files}}',
    undoLabel: 'Undo {label}',
    batchNotFound: 'File operation not found',
    cannotUndo: "This operation can''t be undone ({state})",
    primaryFailed: 'Primary file could not be renamed',
    filesFailed: '{count, plural, one {# file} other {# files}} failed',
    cancelled: 'Cancelled before this file was moved',
    outsideLibrary: 'The target folder is outside the library',
    scanRunning: 'A library scan is running; try again when it has finished',
    folderNotFound: 'Folder not found',
    sourceOffline: 'Library folder is offline',
    sourceReadOnly: 'Library folder is read-only',
    fileMissing: 'File is missing',
    targetNotFound: 'Choose a library folder to organize into',
    targetOffline: '{name} is offline',
    targetReadOnly: '{name} is read-only',
    targetExcluded: 'The target folder is skipped by the include/exclude patterns in Settings › Library',
    noDate: 'No capture date',
    nothingToOrganize: 'Nothing to move',
    organizeLabel: 'Organize {count, plural, one {# photo} other {# photos}} into folders',
    fileNotFound: 'File not found',
    fileLeftAt: '{error}; file left at {path}',
    interruptedBeforeStart: 'Interrupted before start',
    interruptedKept: 'Interrupted; original name kept',
    interruptedLeftAt: 'Interrupted; file left at {path}',
    recoveryFailed: 'Recovery failed: {error}',
    recovered: 'Recovered after an interruption',
    exportRunning: 'An export is already running',
    exportFolderExpired: 'The folder selection expired; choose the destination again',
    exportNotFolder: 'Destination is not a folder',
    notAFolder: 'Not a folder',
    backupFolderExpired: 'The folder selection expired; choose the folder again',
    backupCantWrite: "CK Viewer can''t write to {path}",
    backupRunning: 'A backup is already running',
    backingUp: 'Backing up catalog…',
    backupFinished: 'Backup finished',
    backupNotFound: 'Backup not found',
    cantRestore: "Can''t restore {name}: {error}",
    backupFileExpired: 'The file selection expired; choose the backup again',
    chooseBackupFile: 'Choose a catalog backup file (.sqlite)',
    notBackup: 'not a CK Viewer catalog backup ({error})',
    notBackupNoVersion: 'not a CK Viewer catalog backup (no schema version)',
    integrityFailed: 'backup failed integrity check ({result})',
    notCatalog: 'not a CK Viewer catalog',
    backupNewer: 'backup schema v{version} is newer than this app (v{latest})',
    invalidRestoreRequest: 'invalid restore request',
    backupFileMissing: 'backup file not found'
  },
  trash: {
    gone: 'Item is no longer in Recently Deleted',
    alreadyPutBack: 'Already put back'
  },
  scan: {
    outsideLibrary: 'That file is outside your library folders. Add its folder to the library first, or choose a file inside it.',
    excluded: 'That file is skipped by the include/exclude patterns in Settings › Library.',
    folderNotCatalogued: 'The folder of that file could not be catalogued',
    notMissing: 'The original of this photo is not missing',
    unsupported: 'Not a supported photo or video file',
    requestExpired: 'This request expired; choose the file again',
    notAFile: 'Not a file'
  },
  models: {
    names: {
      yunet: 'YuNet face detector',
      sface: 'SFace (fast)',
      auraface: 'AuraFace v1 (high accuracy)',
      siglip2: 'SigLIP 2 base (semantic search)',
      florence2: 'Florence-2 base (captions & text recognition)'
    },
    descriptions: {
      yunet: 'Fast face detector with 5 landmarks (OpenCV Zoo). Bundled.',
      sface: '128-d face embeddings (OpenCV Zoo). Bundled; gives clusters within minutes.',
      auraface: '512-d ArcFace-compatible embeddings (fal AuraFace, IResNet100). Re-embeds faces in the background for better recognition.',
      siglip2: 'Multilingual image–text embeddings for natural-language search, find similar, and near-duplicates (int8).',
      florence2: 'Describes photos and reads the text in them, on this computer (Microsoft Florence-2 base, 0.23 B parameters).'
    },
    installFirst: 'Install {name} first',
    onlyInstalled: '{name} is the only installed model for this task',
    bundled: '{name} is bundled with the app',
    installing: '{name} is being installed',
    badAddress: 'Enter a complete address that starts with https://.',
    folderAddress: 'This model has several files. Enter the address of the folder that holds them: {files}',
    fileGone: 'The chosen file no longer exists',
    notAFileOf: '{file} is not a file of {name} ({files})',
    noneIn: 'None of {files} is in {folder}',
    shaMismatch: '{file}: SHA-256 does not match the catalog entry for {name}. Nothing was installed from it.',
    bundledNotRemovable: 'Bundled models cannot be removed'
  },
  assets: {
    dragLimit: 'Resized drag works with up to {count, number} photos — use Export for more',
    nothingToDrag: 'Nothing to drag: videos and offline photos have no resized copy',
    preparingDrag: 'Preparing {count, number} resized copies ({px, number} px) — keep holding…',
    videoUnsupported: 'This video format cannot be decoded on this Mac'
  },
  events: {
    notFound: 'Event not found',
    /**
     * Day ranges: "24 Dec 2023", "10–16 May 2025", "28 Apr – 3 May 2025", "30 Dec 2023 – 2 Jan 2024". `month`/`endMonth`
     * are dates: the skeleton picks the month name width (`::MMM` short, `::MMMM` long).
     */
    days: {
      single: '{day} {month, date, ::MMM} {year}',
      sameMonth: '{day}–{endDay} {month, date, ::MMM} {year}',
      sameYear: '{day} {month, date, ::MMM} – {endDay} {endMonth, date, ::MMM} {year}',
      span: '{day} {month, date, ::MMM} {year} – {endDay} {endMonth, date, ::MMM} {endYear}'
    },
    /** Month ranges: "May 2025", "Apr–May 2025", "Dec 2023 – Jan 2024". */
    months: {
      single: '{month, date, ::MMM} {year}',
      sameYear: '{month, date, ::MMM}–{endMonth, date, ::MMM} {year}',
      span: '{month, date, ::MMM} {year} – {endMonth, date, ::MMM} {endYear}'
    },
    /** Name lists: "A", "A & B", "A, B & C". */
    names: {
      list: '{list}, {name}',
      last: '{list} & {name}',
      andMore: '{names} & {count, number} more'
    },
    titles: {
      trip: 'Trip, {dates}',
      weekend: 'Weekend in {place}',
      tripTo: 'Trip to {place}, {months}',
      tripToMany: 'Trip to {first}, {second} & {count, number} more, {months}',
      place: '{place}, {dates}',
      placesMore: '{first}, {second} & more, {dates}'
    },
    continents: {
      EU: 'Europe',
      AS: 'Asia',
      AF: 'Africa',
      NA: 'North America',
      SA: 'South America',
      OC: 'Oceania',
      AN: 'Antarctica'
    }
  },
  memories: {
    yearsAgo: '{count, plural, one {# year ago} other {# years ago}}',
    onThisDay: 'On this day',
    onThisDayYear: 'On this day · {year}',
    personLastYear: '{name} · last 12 months',
    personYear: '{name} · {year}',
    bestLastYear: 'Best of the last 12 months',
    bestOfYear: 'Best of {year}'
  }
} as const
