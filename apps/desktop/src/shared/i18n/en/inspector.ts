export const inspector = {
  label: 'Inspector',
  noPhoto: 'No photo selected',
  noPhotoBody: 'Select a photo to see its details.',
  selected: '{title} · {count} selected',
  forAll: '{field} for all {count} photos',
  rating: {
    title: 'Rating & Labels',
    multi: 'Rating',
    pick: 'Pick',
    reject: 'Reject'
  },
  description: {
    title: 'Description',
    titleField: 'Title',
    caption: 'Caption',
    multiHint: 'Typed text replaces the field on every selected photo; empty fields stay unchanged.'
  },
  file: {
    title: 'File',
    format: 'Format',
    formatRaw: '{fmt} (RAW)',
    dimensions: 'Dimensions',
    dimensionsValue: '{w} × {h} ({mp, number, ::.0} MP)',
    size: 'Size',
    modified: 'Modified',
    status: 'Status',
    statusValue: '{status, select, present {Present} missing {Missing} unreadable {Unreadable} trashed {In the Trash} other {{status}}}',
    offline: 'Offline / missing',
    sharpness: 'Sharpness'
  },
  camera: {
    title: 'Camera',
    camera: 'Camera',
    lens: 'Lens',
    serial: 'Serial',
    software: 'Software',
    color: 'Color',
    bitDepth: '{space} · {bits}-bit'
  },
  exposure: {
    title: 'Exposure',
    taken: 'Taken',
    shutter: 'Shutter',
    aperture: 'Aperture',
    iso: 'ISO',
    focal: 'Focal length',
    focalValue: '{focal} mm',
    focalEq: '{focal} mm ({eq} mm eq.)',
    compensation: 'Compensation',
    compensationValue: '{bias} EV',
    flash: 'Flash',
    fired: 'Fired',
    noFlash: 'No flash',
    metering: 'Metering',
    whiteBalance: 'White balance'
  },
  gps: {
    title: 'GPS',
    latitude: 'Latitude',
    longitude: 'Longitude',
    altitude: 'Altitude',
    altitudeValue: '{alt} m',
    source: 'Source',
    place: 'Place',
    landmark: 'Landmark',
    sources: { exif: 'Camera', xmp: 'XMP', manual: 'Set by you', gpx: 'GPX track', inferred: 'Estimated' }
  },
  iptc: {
    title: 'IPTC',
    creator: 'Creator',
    copyright: 'Copyright',
    name: 'Name',
    copyrightPlaceholder: '© Year Name',
    headline: 'Headline',
    location: 'Location',
    inFile: 'In file'
  },
  raw: {
    title: 'Raw Tags',
    showAll: 'Show all fields',
    filter: 'Filter fields',
    offline: 'File offline: showing the copy from the last read.'
  }
} as const
