/** On-device AI features in the renderer: captions and text recognition (vision). */
export const ai = {
  vision: {
    panelTitle: '{mac, select, yes {On This Mac} other {On This PC}}',
    kind: {
      caption: 'Caption',
      detailed: 'Description',
      ocr: 'Recognized text'
    },
    provenance: 'Made on {mac, select, yes {this Mac} other {this PC}} by {model} (version {version}) · {date}. Nothing left your computer.',
    usedAsCaption: 'Used as the caption',
    dismiss: 'Dismiss',
    useAsCaption: 'Use as Caption',
    describe: '{mac, select, yes {Describe on This Mac} other {Describe on This PC}}',
    describeAgain: 'Describe Again',
    recognize: 'Recognize Text',
    recognizeAgain: 'Recognize Again',
    menu: {
      describe: '{mac, select, yes {Describe on This Mac} other {Describe on This PC}}',
      ocr: 'Recognize Text'
    },
    selectFirst: 'Select photos first',
    notInstalled: 'Install the Florence-2 model in Settings › AI Models to describe photos and read their text.',
    openSettings: 'Open Settings',
    queuedCaption: 'Describing {count, plural, one {# photo} other {# photos}}…',
    queuedOcr: 'Recognizing text in {count, plural, one {# photo} other {# photos}}…',
    settings: {
      title: 'Captions & text recognition',
      needsModel: 'Install {name} above first.',
      captions: '{mac, select, yes {Describe photos on this Mac} other {Describe photos on this PC}}',
      captionsDesc:
        'Writes a description of every photo in the background. Descriptions are searchable and shown in the inspector as suggestions; use one as the caption with a click.',
      detail: 'Description length',
      detailed: 'Paragraph',
      detailedDesc: 'A few sentences about subjects, setting and colours. Best for search; about 2 s per photo.',
      short: 'One sentence',
      shortDesc: 'A short caption. About 1.5 s per photo. Changing the length describes all photos again.',
      ocr: 'Recognize text in photos',
      ocrDesc: 'Reads signs, documents, screenshots and labels so search finds them; search has:text lists photos with text.',
      progress: 'Progress',
      progressDesc: '{captioned} described · {withText} with text{pendingN, plural, =0 {} other { · {pending} waiting}}'
    }
  }
} as const
