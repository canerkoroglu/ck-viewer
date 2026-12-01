/** Core text for the LLM, importer, geo, search and on-device vision areas: sections `llm`, `importers`, `geo`, `search`, `vision` only. */
export const coreIntel = {
  llm: {
    /** Payload fields listed in the consent dialog. */
    fields: {
      date: 'Capture date (month only)',
      camera: 'Camera model',
      tags: 'Your tags',
      text: 'Title and caption',
      place: 'Place names',
      gps: 'GPS coordinates',
      people: 'Person names',
      filename: 'File names (no folders)'
    },
    /** Consent dialog purpose titles (photo runs also use them as job labels). */
    purpose: {
      analyze: 'Analyze selected photos',
      ask: 'Ask about your library',
      describeCaption: 'Describe photos (caption)',
      describeDetailed: 'Describe photos (detailed)',
      suggestTags: 'Suggest tags',
      summarizeCollection: 'Summarize a collection',
      summarizeSelection: 'Summarize selected photos',
      test: 'Test connection',
      rewrite: 'Rewrite a search'
    },
    /** Extra lines in the consent dialog ("what is sent"). */
    consent: {
      question: 'Your question',
      chatHistory: 'Your question and the earlier messages of this chat',
      lookups: 'Answers to the model’s library lookups: photo counts, photo ids, and only the fields listed here',
      collectionNames: 'Names of albums and events it looks up (masked like captions)',
      tagVocabulary: 'Tag names from your library ({count, number})',
      collectionStats: 'Collection statistics (counts, date spread, top values) built only from the fields listed here',
      testPrompt: 'A fixed test prompt (“Reply with OK”)',
      searchText: 'Your search text',
      today: 'Today’s date',
      tagNames: 'Tag names ({count, number})',
      placeNames: 'Place names ({count, number})',
      withCount: '{label} ({count, number})'
    },
    result: {
      nothingSent: 'Nothing was sent',
      noPhotoAvailable: 'No selected photo is available (offline, missing or a video)',
      noPhotoOnline: 'No selected photo is available (offline or missing)',
      analyzed: 'Analyzed {count, plural, one {# photo} other {# photos}}{capTotal, plural, =0 {} other { (first {max, number} of #)}}',
      run: '{done, number} done{failed, plural, =0 {} other {, # failed}}{skipped, plural, =0 {} other {, # skipped}}{capTotal, plural, =0 {} other { (first {max, number} of #)}}',
      tagSuggestions: '{message}; {count, plural, one {# tag suggestion} other {# tag suggestions}} added',
      summarySaved: 'Summary saved',
      summaryReady: 'Summary ready',
      testCancelled: 'Cancelled — nothing was sent',
      testConnected: 'Connected to {model}: “{reply}”',
      askGaveUp: 'I could not finish looking this up within the allowed number of steps. Try a more specific question.',
      assistantResults: 'Assistant results'
    },
    /** Ask-about-your-library step summaries shown under the answer. */
    steps: {
      searched: 'Searched “{label}”: {count, number} found',
      searchedAll: 'Searched all photos: {count, number} found',
      counted: 'Counted {count, number} photos by {field}',
      countedLabel: 'Counted {count, number} photos by {field} (“{label}”)',
      people: 'Listed {count, number} people',
      places: 'Listed {count, number} places',
      tags: 'Listed {count, number} tags',
      albums: 'Listed {count, number} albums',
      events: 'Listed {count, number} events',
      showed: 'Showed {count, number} photos'
    },
    undo: {
      useDescription: 'Use AI description as caption'
    },
    errors: {
      busy: 'Another AI request is running',
      visionOff: '{name} has vision turned off',
      visionOffSummary: '{name} has vision turned off; summarize without photos',
      visionOffRewrite: '{name} has vision turned off; remove the attached photos',
      disabled: '{name} is disabled',
      offline: 'Offline mode is on. Turn it off in Settings › Privacy to use AI providers.',
      providerNotFound: 'AI provider not found',
      providerMissing: 'Provider not found',
      invalidSealedKey: 'Invalid sealed key',
      answerExpired: 'This answer is no longer available; analyze the photos again',
      askFirst: 'Ask a question first',
      stopped: 'Stopped',
      noAnswer: 'No answer',
      descriptionNotFound: 'Description not found',
      folderExpired: 'The folder selection expired; choose the destination again',
      noTags: 'Create some tags first: suggestions only use your existing tags',
      collectionNotFound: 'Collection not found',
      nothingToSummarize: 'There are no photos to summarize',
      noAttachedPhoto: 'None of the attached photos is available (offline, missing or a video)'
    },
    /** Endpoint validation (Settings › AI providers). */
    endpoint: {
      required: 'An endpoint URL is required for this provider',
      invalidUrl: 'Invalid URL',
      protocol: 'Only http(s) endpoints are supported',
      credentials: 'Put credentials in the API key field, not the URL',
      https: 'Cloud endpoints must use HTTPS'
    },
    /** Provider response errors surfaced to the user. */
    provider: {
      unexpectedAnthropic: 'Unexpected response from Anthropic',
      unexpectedGemini: 'Unexpected response from Gemini',
      unexpected: 'Unexpected response from provider',
      blocked: 'Request blocked by provider ({reason})',
      refused: 'Provider refused: {reason}',
      empty: 'Provider returned an empty answer',
      noJson: 'Answer did not contain JSON',
      badJson: 'Answer contained malformed JSON',
      badFormat: 'Answer did not match the expected format',
      emptySearch: 'The provider returned an empty search',
      hintKey: 'check the API key',
      hintEndpoint: 'check the endpoint URL and model name',
      hintRateLimit: 'rate limited'
    }
  },
  importers: {
    jobs: {
      import: 'Import',
      importFrom: 'Import from {app}'
    },
    progress: {
      reading: 'Reading catalog…',
      matching: 'Matching {count, number} photos…',
      applying: 'Applying…',
      applyingCount: 'Applying… {done, number} of {total, number}',
      creatingAlbums: 'Creating albums…',
      scanning: 'Scanning the Photos library’s originals… {count, number} photos so far',
      done: 'Done'
    },
    /** Album folder that receives imported collections. */
    libraryFolder: 'Imported from {app}',
    untitled: 'Untitled',
    notes: {
      digikamAlbums: 'digiKam albums are folders on disk, so they are not recreated as albums; tags, ratings, labels and faces are imported.',
      virtualCopies: "{count, plural, one {# virtual copy} other {# virtual copies}} skipped (they share their master''s file).",
      smartCollections:
        '{count, plural, one {# smart collection} other {# smart collections}} skipped (rules are Lightroom-specific; recreate them as smart albums).',
      notDownloaded:
        '{count, plural, one {# photo is} other {# photos are}} not downloaded: with “Optimize Mac Storage” their originals are only in iCloud. Turn on “Download Originals to this Mac” in Photos › Settings › iCloud, then import again.',
      applePhotosTrashed: '{count, plural, one {# photo} other {# photos}} in Recently Deleted skipped.',
      applePhotosShared: '{count, plural, one {# photo} other {# photos}} from shared albums skipped.',
      applePhotosReferenced:
        '{count, plural, one {# referenced photo is} other {# referenced photos are}} stored outside the Photos library: matched by file name, date and size if their folder is in your library.',
      applePhotosAlbumsSkipped: '{count, plural, one {# shared or smart album} other {# shared or smart albums}} skipped.',
      applePhotosEditedFaces:
        '{count, plural, one {# named face} other {# named faces}} on cropped photos skipped (their position refers to the edited version).'
    },
    errors: {
      notLightroom: 'Not a Lightroom Classic catalog (.lrcat)',
      notDigikam: 'Not a digiKam database (digikam4.db)',
      notApplePhotos: 'Not an Apple Photos library (.photoslibrary from macOS 10.15 or later)',
      noOriginals: 'This Photos library has no originals folder on this Mac',
      fullDiskAccess:
        'macOS doesn’t allow CK Viewer to read this file. Grant Full Disk Access in System Settings › Privacy & Security › Full Disk Access, then try again.',
      fileNotFound: 'Catalog file not found',
      cannotRead: 'Cannot read catalog ({error}). If the other app is writing to it, close it and retry.',
      tokenExpired: 'File access token expired; choose the catalog again',
      notCatalog: 'Not a catalog file',
      runNotFound: 'Import run not found',
      busy: 'Another import is running',
      running: 'An import is running',
      previewExpired: 'This preview has expired; choose the catalog again',
      cancelled: 'Cancelled; the changes applied so far can be undone',
      nothingToUndo: 'This import has nothing left to undo'
    }
  },
  geo: {
    jobs: {
      geocode: 'Finding places',
      downloadPack: 'Downloading offline map: {name}',
      geotagGpx: 'Geotagging from GPX'
    },
    undo: {
      setLocation: '{count, plural, one {Set Location} other {Set Location of # Photos}}',
      removeLocation: '{count, plural, one {Remove Location} other {Remove Location of # Photos}}',
      revertLocation: 'Revert Location',
      geotagGpx: '{count, plural, one {Geotag Photo from GPX} other {Geotag # Photos from GPX}}'
    },
    attribution: 'Contains data from GeoNames (geonames.org), CC BY 4.0',
    packs: {
      downloaded: 'Offline map “{name}” downloaded',
      cancelled: 'Offline map “{name}” download cancelled',
      incomplete: 'Offline map “{name}” incomplete ({reason})',
      itemsFailed: '{count, number} items failed'
    },
    gpx: {
      notGpx: 'Not a GPX file',
      malformed: 'Not readable as XML',
      tooLarge: 'Larger than {mb, number} MB',
      unreadable: 'Could not be read',
      noTimes: 'No track points with times: GPX logs need timestamps to match photos',
      expired: 'The track logs are no longer loaded; choose the GPX files again',
      badZone: 'Unknown time zone {zone}'
    },
    errors: {
      noPhotos: 'No photos selected',
      packsOffline: 'Offline mode is on. Turn it off in Settings › Privacy to download map areas.',
      zoomRange: 'The lowest zoom must not exceed the highest zoom',
      emptyArea: 'Empty area',
      areaTooLarge: 'This area is too large for one offline map; choose a smaller area or a lower zoom',
      packBusy: 'Another offline map is downloading',
      packNotFound: 'Offline map not found',
      onlineSearchOff: 'Online place search is off. Turn it on in Settings › Maps & Places.',
      onlineSearchOffline: 'Offline mode is on: online place search is unavailable.'
    }
  },
  search: {
    jobs: {
      embed: 'Indexing for semantic search',
      labels: 'Suggesting tags'
    },
    /** Result-list titles of semantic / similar-photo sources. */
    sources: {
      semantic: '“{text}”',
      similarMany: 'Similar to {count, number} photos',
      similarOne: 'Similar to {name}',
      photoFallback: 'photo {id}'
    },
    semantic: {
      installed: 'Semantic search model installed — indexing photos in the background',
      installFailed: 'Semantic search model download failed: {error}'
    },
    models: {
      downloadFailed: 'Model download failed: {error}',
      tokenExpired: 'File access token expired; choose the file again'
    },
    rules: {
      unsupported: 'Unsupported rule {field} {cmp}',
      tooDeep: 'Rule nesting too deep'
    },
    errors: {
      noThumbnail: 'The photo has no thumbnail yet; try again in a moment',
      semanticOff: 'Semantic search is off. Turn it on in Settings → Semantic search.'
    }
  },
  vision: {
    jobs: {
      describe: 'Describing photos on this computer',
      ocr: 'Recognizing text',
      ocrTask: 'Recognizing text in photos'
    },
    result: {
      failed: '{count, plural, one {# photo} other {# photos}} could not be processed: {error}'
    },
    errors: {
      notInstalled: 'Install the Florence-2 model in Settings › AI Models first.',
      noImages: 'No photos to process (videos are skipped).'
    }
  }
} as const
