import type { Translation } from '../index'

export const events = {
  section: 'Etkinlikler',
  allEvents: 'Tüm Etkinlikler',
  allEventsCount: 'Tüm Etkinlikler ({count, number})',
  menuRename: 'Yeniden Adlandır…',
  menuShowOnMap: 'Haritada Göster',
  navSettings: 'Ayarlar',
  titlePlaceholder: 'Başlık',
  renamedFrom: 'Eski adı: “{title}”',
  rename: 'Yeniden Adlandır',
  tripBadge: 'Seyahat · {days, plural, other {# gün}}',
  autoTitle: 'Başlık otomatik oluşturuldu',
  kmFromHome: '· evden {km, number} km',
  recomputed: '{trips, number} seyahat ve {events, number} etkinlik',
  heading: 'Etkinlikler ve Seyahatler',
  tabAll: 'Tümü',
  tabTrips: 'Seyahatler',
  tabEvents: 'Etkinlikler',
  settings: 'Ayarlar…',
  recompute: 'Yeniden Hesapla',
  noTrips: 'Henüz seyahat yok',
  noEvents: 'Henüz etkinlik yok',
  findNow: 'Etkinlikleri şimdi bul',
  emptyBody:
    'Fotoğraflar zaman aralıklarına göre etkinliklere, evden uzakta çekildiklerinde ise seyahatlere gruplanır. Başlıklar fotoğraflarınızdaki yerlerden gelir — istediğinizi yeniden adlandırın, verdiğiniz adlar korunur.',
  yearTrips: '{count, number} seyahat · ',
  yearPhotos: '{count, number} fotoğraf',
  showYearOnMap: '{year} yılını haritada göster'
} as const satisfies Translation<'events'>
