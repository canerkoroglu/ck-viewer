/** Text produced by the media utility process (decode errors, export warnings) that reaches the UI. */
export const media = {
  errors: {
    unsupportedFormat: 'Unsupported format: {ext}',
    rawNoPreview: 'RAW without usable embedded preview',
    videoNeedsHelper: 'Video conversion needs the ck-imageio helper (macOS)'
  },
  export: {
    rawMetadataKept: 'RAW keeps camera EXIF; location, XMP and IPTC removed',
    metadataCopyFailed: 'metadata copy: {error}',
    sidecarMergeFailed: 'sidecar merge: {error}'
  }
} as const
