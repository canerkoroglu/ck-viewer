import type { Translation } from '../index'

export const common = {
  ok: 'Tamam',
  cancel: 'Vazgeç',
  close: 'Kapat',
  done: 'Bitti',
  save: 'Kaydet',
  delete: 'Sil',
  remove: 'Kaldır',
  rename: 'Yeniden Adlandır',
  edit: 'Düzenle',
  undo: 'Geri Al',
  continue: 'Devam',
  back: 'Geri',
  next: 'İleri',
  reset: 'Sıfırla',
  clear: 'Temizle',
  show: 'Göster',
  none: 'Hiçbiri',
  loading: 'Yükleniyor…',
  restartNow: 'Şimdi Yeniden Başlat',
  photos: '{count, plural, other {# fotoğraf}}',
  selected: '{count, number} seçili'
} as const satisfies Translation<'common'>
