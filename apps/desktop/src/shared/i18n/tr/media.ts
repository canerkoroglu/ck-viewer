import type { Translation } from '../index'

export const media = {
  errors: {
    unsupportedFormat: 'Desteklenmeyen biçim: {ext}',
    rawNoPreview: 'Kullanılabilir gömülü önizlemesi olmayan RAW',
    videoNeedsHelper: 'Video dönüştürme için ck-imageio yardımcısı gerekir (macOS)'
  },
  export: {
    rawMetadataKept: 'RAW, fotoğraf makinesinin EXIF verilerini korur; konum, XMP ve IPTC kaldırıldı',
    metadataCopyFailed: 'meta veri kopyalama: {error}',
    sidecarMergeFailed: 'yan dosya birleştirme: {error}'
  }
} as const satisfies Translation<'media'>
