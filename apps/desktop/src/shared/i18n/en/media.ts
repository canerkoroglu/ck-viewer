/** Text produced by the media utility process (decode errors, export warnings) that reaches the UI. */
export const media = {
  errors: {
    unsupportedFormat: 'Unsupported format: {ext}',
    heicCodec:
      'Windows needs two extensions from the Microsoft Store to open HEIC photos: “HEIF Image Extensions” and “HEVC Video Extensions”. Install them, then restart CK Viewer.',
    rawNoPreview: 'RAW without usable embedded preview',
    videoNeedsHelper: 'Video conversion needs the ck-imageio helper (macOS)'
  },
  export: {
    rawMetadataKept: 'RAW keeps camera EXIF; location, XMP and IPTC removed',
    metadataCopyFailed: 'metadata copy: {error}',
    sidecarMergeFailed: 'sidecar merge: {error}'
  }
} as const
