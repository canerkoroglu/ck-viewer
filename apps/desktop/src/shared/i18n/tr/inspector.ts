import type { Translation } from '../index'

export const inspector = {
  label: 'Denetçi',
  noPhoto: 'Seçili fotoğraf yok',
  noPhotoBody: 'Ayrıntılarını görmek için bir fotoğraf seçin.',
  selected: '{title} · {count} seçili',
  forAll: '{count} fotoğrafın tümü için {field}',
  rating: {
    title: 'Puan ve Renk Etiketleri',
    multi: 'Puan',
    pick: 'Seç',
    reject: 'Reddet'
  },
  description: {
    title: 'Başlık ve Açıklama',
    titleField: 'Başlık',
    caption: 'Açıklama',
    multiHint: 'Yazılan metin, seçili her fotoğrafta alanın yerine geçer; boş alanlar değişmez.'
  },
  file: {
    title: 'Dosya',
    format: 'Biçim',
    formatRaw: '{fmt} (RAW)',
    dimensions: 'Ölçüler',
    dimensionsValue: '{w} × {h} ({mp, number, ::.0} MP)',
    size: 'Boyut',
    modified: 'Değiştirilme',
    status: 'Durum',
    statusValue: '{status, select, present {Mevcut} missing {Eksik} unreadable {Okunamıyor} trashed {Çöp Sepetinde} other {{status}}}',
    offline: 'Çevrimdışı / eksik',
    sharpness: 'Netlik'
  },
  camera: {
    title: 'Fotoğraf Makinesi',
    camera: 'Fotoğraf makinesi',
    lens: 'Objektif',
    serial: 'Seri no.',
    software: 'Yazılım',
    color: 'Renk',
    bitDepth: '{space} · {bits} bit'
  },
  exposure: {
    title: 'Pozlama',
    taken: 'Çekim',
    shutter: 'Enstantane',
    aperture: 'Diyafram',
    iso: 'ISO',
    focal: 'Odak uzaklığı',
    focalValue: '{focal} mm',
    focalEq: '{focal} mm ({eq} mm eşdeğeri)',
    compensation: 'Pozlama telafisi',
    compensationValue: '{bias} EV',
    flash: 'Flaş',
    fired: 'Patladı',
    noFlash: 'Flaş yok',
    metering: 'Ölçüm',
    whiteBalance: 'Beyaz dengesi'
  },
  gps: {
    title: 'GPS',
    latitude: 'Enlem',
    longitude: 'Boylam',
    altitude: 'Rakım',
    altitudeValue: '{alt} m',
    source: 'Kaynak',
    place: 'Yer',
    landmark: 'Simge yer',
    sources: { exif: 'Fotoğraf makinesi', xmp: 'XMP', manual: 'Sizin ayarladığınız', gpx: 'GPX izi', inferred: 'Tahmini' }
  },
  iptc: {
    title: 'IPTC',
    creator: 'Oluşturan',
    copyright: 'Telif hakkı',
    name: 'Ad',
    copyrightPlaceholder: '© Yıl Ad',
    headline: 'Manşet',
    location: 'Konum',
    inFile: 'Dosyada'
  },
  raw: {
    title: 'Ham Etiketler',
    showAll: 'Tüm alanları göster',
    filter: 'Alanları süz',
    offline: 'Dosya çevrimdışı: son okumadaki kopya gösteriliyor.'
  }
} as const satisfies Translation<'inspector'>
