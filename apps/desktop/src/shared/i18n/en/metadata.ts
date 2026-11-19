/** Metadata safety (XMP sidecars, conflicts, revert) and custom labels. */
export const metadata = {
  keepCkValues: 'Keep CK Values',
  useFileValues: 'Use File Values',
  mergeKeywords: 'Merge Keywords',
  revert: 'Revert Metadata Change',
  revertSelection: 'Revert Metadata Change of Selection',
  field: {
    rating: 'Rating',
    label: 'Color label',
    title: 'Title',
    caption: 'Caption',
    creator: 'Creator',
    copyright: 'Copyright',
    keywords: 'Keywords',
    eventName: 'Event name',
    eventCast: 'Cast',
    eventVenue: 'Venue',
    eventCity: 'Event city',
    eventCountry: 'Event country'
  },
  owned: {
    rejected: 'Rejected',
    noStars: 'No stars',
    picked: '{rating} · Picked'
  },
  prompt: {
    newTitle: 'New Label',
    renameTitle: 'Rename Label',
    name: 'Name',
    placeholder: 'e.g. Client A',
    create: 'Create'
  },
  deleteConfirm: 'Delete the label “{name}”?',
  deleteDetail:
    '{count, plural, =0 {} one {It is removed from # photo. } other {It is removed from # photos. }}Labels live only in the catalog; no file is changed.',
  menu: {
    customLabel: 'Custom Label',
    addToSelection: 'Add to Selection',
    removeFromSelection: 'Remove from Selection',
    newWithSelection: 'New Label with Selection…',
    resolve: 'Resolve Metadata Conflicts',
    addNamed: 'Add “{name}” to Selection',
    removeNamed: 'Remove “{name}” from Selection',
    rename: 'Rename…',
    delete: 'Delete…'
  },
  panel: {
    labels: 'Labels',
    labelsSelected: 'Labels · {count, number} selected',
    newLabel: 'New label',
    newLabelEllipsis: 'New label…',
    labelClickHint: 'Click to add to the selection, ⌥-click to remove',
    createLabel: 'Create a label…',
    sidecar: 'Sidecar',
    willBeCreated: 'Will be created',
    sync: 'Sync',
    needsDecision: 'Needs your decision',
    pending: 'Pending',
    inSync: 'In sync',
    conflictsInSelected: 'Conflicts in the {count, number} selected photos:',
    changedElsewhere: '{field} changed in another app',
    ckViewer: 'CK Viewer',
    sidecarFile: 'Sidecar file',
    keepCkValue: 'Keep CK Value',
    useFileValue: 'Use File Value',
    merge: 'Merge',
    differ: '{field}: embedded and sidecar differ (sidecar in use)',
    embedded: 'Embedded',
    useEmbedded: 'Use Embedded Value',
    lastWrite: 'Last write {at} · {fields}'
  },
  settings: {
    labelName: '{label} label name',
    conflictsSource: 'Metadata conflicts',
    conflictsTitle: 'Sidecar conflicts',
    conflictsCount: '{count, plural, one {# photo} other {# photos}} with conflicts',
    conflictsDetail:
      'Another app changed these fields in the XMP sidecar while they were also edited in CK Viewer. They are not overwritten until you choose. Decide per photo in the inspector, or for all of them here.',
    showPhotos: 'Show Photos',
    colorNamesTitle: 'Color label names',
    colorNames: 'Names written to XMP',
    colorNamesDetail:
      'Written as the XMP label (xmp:Label) and recognised when reading sidecars. Match the names your other apps use, e.g. Lightroom’s label set. Changing a name rewrites the label in existing sidecars.',
    colorNameTaken: '“{name}” is already used for another color.',
    customTitle: 'Custom labels',
    newLabel: 'New Label…',
    custom: 'Your own labels',
    customDetail:
      'Stored only in the catalog (never written to files). Assign them from the inspector or the photo context menu; filter with the Labels sidebar section or the “Custom label” smart-album rule.',
    noCustom: 'No custom labels yet.'
  }
} as const
