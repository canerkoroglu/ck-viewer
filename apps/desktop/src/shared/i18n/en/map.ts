/** Map view, places, offline maps and Settings › Maps & Places. */
export const map = {
  attribution: {
    terrain: 'Terrain: Mapzen / AWS Terrain Tiles',
    places: 'Places: GeoNames (CC BY 4.0)'
  },
  settingsTitle: 'Maps & Places',
  showOnMap: 'Show on Map',
  showOnMapLower: 'Show on map',
  openPhoto: 'Open photo',
  notInView: 'This photo is not in the current view',
  downloadSelected: 'Download Selected Area for Offline Use',
  downloadView: 'Download This Area for Offline Use',
  menu: {
    setLocation: 'Set Location…',
    changeLocation: 'Change Location…',
    removeLocation: 'Remove Location'
  },
  search: {
    aria: 'Find a place on the map',
    placeholder: 'Find a place',
    noOffline: 'No offline matches'
  },
  suggest: {
    country: 'Country',
    region: 'Region · {country}',
    city: 'City · {country}'
  },
  label: {
    map: 'Map',
    mapArea: 'Map area',
    inThisArea: 'Photos in this area',
    withoutLocation: 'Without location',
    downloadArea: 'Download Area'
  },
  strip: {
    inArea: 'In area',
    inView: 'In view',
    inAreaCount: 'In area ({count})',
    inViewCount: 'In view ({count})',
    noLocation: 'No location',
    noLocationCount: 'No location ({count})',
    dragHint: 'Drag photos onto the map to set their location',
    liveHint: 'A selected area filters the main grid as you draw it',
    live: 'Filter grid by area',
    clearArea: 'Clear area',
    showInGrid: 'Show in Grid',
    emptyArea: 'No geotagged photos here',
    emptyNoLocation: 'Every photo has a location',
    more: '+{count} more'
  }
} as const
