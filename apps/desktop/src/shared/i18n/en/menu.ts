/** Native application menu (main/menu.ts). Role items repeat Electron's default English labels so they can be translated. */
export const menu = {
  app: {
    about: 'About {app}',
    installUpdate: 'Install Update from File…',
    settings: 'Settings…',
    services: 'Services',
    hide: 'Hide {app}',
    hideOthers: 'Hide Others',
    showAll: 'Show All',
    quit: 'Quit {app}'
  },
  file: {
    title: 'File',
    addFolder: 'Add Folder…',
    newCatalog: 'New Catalog…',
    openCatalog: 'Open Catalog…',
    openRecentCatalog: 'Open Recent Catalog',
    catalogSettings: 'Catalog Settings…',
    showCatalog: 'Show Catalog in Finder',
    goToFolder: 'Go to Folder…',
    nextFolder: 'Next Folder',
    previousFolder: 'Previous Folder',
    enclosingFolder: 'Enclosing Folder',
    import: 'Import',
    importLightroom: 'From Lightroom Catalog (.lrcat)…',
    importCard: 'From Card, Camera or Folder…',
    importDigikam: 'From digiKam Database…',
    importApplePhotos: 'From Apple Photos Library…',
    closeWindow: 'Close Window',
    /** Windows: Electron's label for the quit role. */
    exit: 'Exit',
    /** Linux: Electron's label for the quit role. */
    quit: 'Quit'
  },
  edit: {
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select All',
    selectNone: 'Select None',
    find: 'Find',
    findDuplicates: 'Find Duplicates…',
    rotateRight: 'Rotate Right',
    rotateLeft: 'Rotate Left'
  },
  view: {
    title: 'View',
    grid: 'Grid',
    list: 'List',
    timeline: 'Timeline',
    map: 'Map',
    toggleSidebar: 'Toggle Sidebar',
    toggleInspector: 'Toggle Inspector',
    jobCenter: 'Job Center',
    largerThumbnails: 'Larger Thumbnails',
    smallerThumbnails: 'Smaller Thumbnails',
    slideshow: 'Slideshow',
    quickLook: 'Quick Look',
    cycleTileStyle: 'Cycle Tile Style',
    cyclePreviewPane: 'Cycle Preview Pane',
    stepThrough: 'Step Through Selection / All',
    viewDefaultAllFolders: 'Use View Options as Default for All Folders',
    toggleFullScreen: 'Toggle Full Screen',
    toggleDevTools: 'Toggle Developer Tools',
    reload: 'Reload'
  },
  window: {
    title: 'Window',
    minimize: 'Minimize',
    zoom: 'Zoom',
    bringAllToFront: 'Bring All to Front'
  },
  help: {
    title: 'Help',
    tour: 'Take the Tour',
    shortcuts: 'Keyboard Shortcuts',
    commandPalette: 'Command Palette',
    osmCopyright: 'OpenStreetMap Copyright'
  }
} as const
