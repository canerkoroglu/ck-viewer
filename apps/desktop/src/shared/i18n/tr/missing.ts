import type { Translation } from '../index'

export const missing = {
  locateFile: 'Dosyayı Bul…',
  removeOne: 'Katalogdan Kaldır…',
  removeMany: '{count, plural, other {# Eksik Fotoğrafı}} Katalogdan Kaldır…',
  locateTitle: '“{name}” dosyasını bul (son görüldüğü yer: {path})',
  allFiles: 'Tüm Dosyalar',
  mismatch:
    'Seçilen dosya eksik özgün dosyadan farklı (boyut veya içerik). Puanlar, etiketler ve albümler korunur; küçük resim ve meta veriler seçilen dosyadan yenilenir.',
  replaces: '“{name}” zaten ayrı bir fotoğraf olarak kataloglanmış. O kayıt kaldırılır ve dosyası bu fotoğrafa bağlanır.',
  relinkConfirm: '“{name}” şu konuma yeniden bağlansın mı: {path}?',
  relink: 'Yeniden Bağla',
  relinked: '“{name}” yeniden bağlandı',
  removeConfirm: '{count, plural, other {# eksik fotoğraf}} katalogdan kaldırılsın mı?',
  removeDetail: 'Yalnızca CK Viewer’da saklanan puanlar, etiketler, yüzler ve albüm üyelikleri silinir. Diskteki dosyalara dokunulmaz.',
  removed: '{count, number} fotoğraf katalogdan kaldırıldı'
} as const satisfies Translation<'missing'>
