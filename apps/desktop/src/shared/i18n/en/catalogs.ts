/** Catalogs: native dialogs in main (main/catalog.ts) and Settings › Catalogs / the status bar in the renderer. */
export const catalogs = {
  defaultName: 'Default Catalog',
  problem: {
    missing: 'The catalog “{name}” isn’t available.',
    missingDetail: 'Its folder can’t be found. If it’s on an external drive, connect the drive and try again.',
    newer: 'The catalog “{name}” was created by a newer version of CK Viewer.',
    newerDetail: 'This version ({version}) can’t open it without risking your data. Update CK Viewer to open this catalog.',
    network: 'The catalog “{name}” is on a network volume.',
    networkDetail:
      'Catalogs must be on a disk attached to this Mac (internal, USB or Thunderbolt). Network shares can corrupt the catalog database. Copy the catalog folder to a local disk and open it from there.',
    defaultFolder: 'This is the default catalog’s folder.',
    defaultFolderDetail: 'Choose the default catalog in File › Open Recent Catalog instead.',
    exists: 'A file or folder named “{name}” already exists there.',
    existsDetail: 'Choose another name or location for the new catalog.',
    notCatalog: '“{name}” isn’t a CK Viewer catalog.',
    notCatalogDetail: 'Choose a .ckcatalog folder (or the catalog.sqlite file inside one).',
    unreadable: 'The catalog “{name}” can’t be read.'
  },
  lock: {
    held: 'The catalog “{name}” is open in another copy of CK Viewer.',
    heldDetail: 'Quit the other copy (process {pid}) first: a catalog can only be open in one place at a time.',
    foreign: 'The catalog “{name}” is in use on “{host}”.',
    foreignDetail:
      '“{host}” last confirmed it had the catalog open on {since}. If CK Viewer isn’t running there any more (for example the drive was unplugged without quitting), you can open it here.',
    overrideWarning: 'Opening a catalog that is really still open on another Mac can damage it.'
  },
  boot: {
    retry: 'Try Again',
    openDefault: 'Open Default Catalog',
    openAnyway: 'Open Anyway',
    quit: 'Quit'
  },
  switch: {
    confirm: 'Switch to the catalog “{name}”?',
    detail: 'CK Viewer restarts to open it. Background work in this catalog resumes when you open it again.',
    button: 'Switch and Restart'
  },
  new: {
    title: 'New Catalog',
    defaultName: 'CK Catalog',
    create: 'Create',
    nameLabel: 'Catalog name:',
    confirm: 'Create the catalog “{name}” and switch to it?',
    detail:
      '{folder}\n\nThe new catalog starts empty: add folders to it after the restart. Put it next to your photos on an external drive to take both to another Mac.',
    cachesInside: 'Keep thumbnails and previews in the catalog folder (portable)',
    createAndSwitch: 'Create and Restart'
  },
  open: {
    title: 'Open Catalog',
    button: 'Open',
    filter: 'CK Viewer catalogs'
  },
  settings: {
    title: 'Catalogs',
    current: 'Open catalog',
    intro:
      'A catalog holds everything CK Viewer knows about your photos: folders, ratings, tags, albums, people, backups and caches. Your photo files stay where they are. Keep separate catalogs for separate collections, or put one on an external drive next to its photos and use it on any Mac.',
    location: 'Location',
    volume: {
      internal: 'This Mac',
      removable: 'External disk “{label}”',
      network: 'Network volume “{label}”',
      unknown: 'Disk “{label}”'
    },
    caches: 'Thumbnails and previews',
    cachesInside: 'Kept in the catalog folder (portable)',
    cachesLocal: 'Kept on this Mac',
    cachesDefault: 'Settings › Maintenance › Cache location',
    backups: 'Backups',
    reveal: 'Show in Finder',
    known: 'Catalogs',
    knownHint: 'Switching restarts CK Viewer with the other catalog.',
    currentBadge: 'Open',
    unavailable: 'Not available',
    switch: 'Switch…',
    forget: 'Remove from List',
    newCatalog: 'New Catalog…',
    openCatalog: 'Open Catalog…',
    portableTitle: 'Portable catalogs',
    portable:
      'Library folders on the same disk as the catalog are found again when that disk is connected at another path or to another Mac. Folders on other disks are matched by their disk’s identity; folders that can’t be found show as offline until you locate them.',
    faceKeys:
      'Face data is encrypted with a key stored in this Mac’s Keychain. On another Mac the names and face assignments carry over, but face matching needs re-indexing there (Settings › Faces offers it).'
  },
  status: {
    label: 'Catalog: {name}',
    open: 'Catalog settings'
  }
} as const
