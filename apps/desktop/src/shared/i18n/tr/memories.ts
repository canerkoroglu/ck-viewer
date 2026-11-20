import type { Translation } from '../index'

export const memories = {
  forYou: 'Sizin İçin',
  refresh: 'Yenile',
  unavailable: 'Anılar kullanılamıyor',
  tryAgain: 'Yeniden dene',
  nothingTitle: 'Henüz geriye bakılacak bir şey yok',
  browseAll: 'Tüm fotoğraflara göz at',
  allPhotos: 'Tüm Fotoğraflar',
  nothingBody: 'Fotoğraflarda önceki yıllardan çekim tarihleri, etkinlikler, adlandırılmış kişiler veya puanlar olduğunda anılar görünür.',
  noPhotosTitle: 'Henüz fotoğraf yok',
  noPhotosBody: 'Bugün, seyahatleri ve öne çıkanları burada görmek için arşive bir klasör ekleyin.',
  onThisDay: 'Geçmişte Bugün',
  showAll: 'Tümünü göster ({count})',
  trips: 'Son seyahatler ve etkinlikler',
  eventsTrips: 'Etkinlikler ve Seyahatler',
  allEvents: 'Tüm etkinlikler',
  tripBadge: 'Seyahat · {days, plural, other {# gün}}',
  monthPastYears: 'Geçmiş yıllarda {month}',
  people: 'Kişiler',
  bestBadge: '★ 4+ ve seçilenler',
  items: '{count} {n, plural, other {öğe}}',
  acrossYears: 'Yıllar boyunca {items}',
  yearsAgo: '{years, plural, other {# yıl önce}}',
  cardLabel: '{title}, {subtitle}, {items}'
} as const satisfies Translation<'memories'>
