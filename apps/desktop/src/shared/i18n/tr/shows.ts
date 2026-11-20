import type { Translation } from '../index'

export const shows = {
  section: 'Gösteriler',
  showAll: 'Tümünü Göster ({count, number})',
  showFewer: 'Daha Az Göster',
  noDate: 'Tarih yok',
  item: '{name} · {date}',
  type: {
    concert: 'Konser',
    theatre: 'Tiyatro',
    festival: 'Festival',
    sport: 'Spor',
    conference: 'Konferans',
    other: 'Diğer'
  },
  panel: {
    title: 'Etkinlik',
    type: 'Tür',
    noType: 'Tür yok',
    name: 'Ad',
    namePlaceholder: 'Sanatçı, gösteri veya turne',
    cast: 'Kadro',
    castPlaceholder: 'Sanatçı ekle…',
    removeCast: 'Kaldır: {name}',
    date: 'Tarih',
    dateFromCapture: 'Kaydedene kadar çekim tarihi',
    venue: 'Mekân',
    venuePlaceholder: 'ör. Küçük Çiftlik Park',
    city: 'Şehir',
    cityPlaceholder: 'ör. İstanbul',
    country: 'Ülke',
    countryPlaceholder: 'Ad veya ISO kodu',
    usePlace: 'Fotoğrafın Yerini Kullan',
    usePlaceHint: 'Şehri ve ülkeyi fotoğrafın yerinden doldur ({place})',
    applyToEvent: '“{event}” Etkinliğine Uygula',
    applyToEventHint: 'Bu etkinlik ayrıntılarını otomatik etkinliğin her fotoğrafına kopyala',
    apply: '{count, number} Fotoğrafa Uygula',
    multiHint: 'Yalnızca doldurduğunuz alanlar uygulanır; boş alanlar her fotoğrafta değişmeden kalır.'
  },
  menu: {
    copy: 'Etkinlik Ayrıntılarını Kopyala',
    paste: 'Etkinlik Ayrıntılarını Yapıştır'
  },
  copied: 'Etkinlik ayrıntıları kopyalandı',
  nothingToCopy: 'Bu fotoğrafın etkinlik ayrıntıları yok'
} as const satisfies Translation<'shows'>
