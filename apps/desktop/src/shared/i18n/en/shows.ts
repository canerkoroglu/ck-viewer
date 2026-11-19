/** Event details on photos ("Shows": concerts, plays, festivals, matches, talks): inspector panel, sidebar, menu. */
export const shows = {
  section: 'Shows',
  showAll: 'Show All ({count, number})',
  showFewer: 'Show Fewer',
  noDate: 'No date',
  item: '{name} · {date}',
  type: {
    concert: 'Concert',
    theatre: 'Theatre',
    festival: 'Festival',
    sport: 'Sport',
    conference: 'Conference',
    other: 'Other'
  },
  panel: {
    title: 'Event',
    type: 'Type',
    noType: 'No type',
    name: 'Name',
    namePlaceholder: 'Artist, show or tour',
    cast: 'Cast',
    castPlaceholder: 'Add a performer…',
    removeCast: 'Remove {name}',
    date: 'Date',
    dateFromCapture: 'Capture date until you save',
    venue: 'Venue',
    venuePlaceholder: 'e.g. Küçük Çiftlik Park',
    city: 'City',
    cityPlaceholder: 'e.g. İstanbul',
    country: 'Country',
    countryPlaceholder: 'Name or ISO code',
    usePlace: 'Use Photo Place',
    usePlaceHint: 'Fill city and country from the photo’s place ({place})',
    applyToEvent: 'Apply to Event “{event}”',
    applyToEventHint: 'Copy these event details to every photo of the automatic event',
    apply: 'Apply to {count, number} Photos',
    multiHint: 'Only the fields you fill in are applied; empty fields stay unchanged on every photo.'
  },
  menu: {
    copy: 'Copy Event Details',
    paste: 'Paste Event Details'
  },
  copied: 'Event details copied',
  nothingToCopy: 'This photo has no event details'
} as const
