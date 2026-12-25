import type { Translation } from '../index'

export const media = {
  errors: {
    unsupportedFormat: 'Desteklenmeyen biçim: {ext}',
    heicCodec:
      'Windows’un HEIC fotoğrafları açması için Microsoft Store’dan iki uzantı gerekir: “HEIF Image Extensions” ve “HEVC Video Extensions”. Yükledikten sonra CK Viewer’ı yeniden başlatın.',
    rawNoPreview: 'Kullanılabilir gömülü önizlemesi olmayan RAW',
    videoNeedsHelper: 'Video dönüştürme için ck-imageio yardımcısı gerekir (macOS)'
  },
  export: {
    rawMetadataKept: 'RAW, fotoğraf makinesinin EXIF verilerini korur; konum, XMP ve IPTC kaldırıldı',
    metadataCopyFailed: 'meta veri kopyalama: {error}',
    sidecarMergeFailed: 'yan dosya birleştirme: {error}'
  }
} as const satisfies Translation<'media'>
