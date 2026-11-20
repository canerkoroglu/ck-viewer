import type { Translation } from '../index'

export const metadata = {
  keepCkValues: 'CK Değerlerini Koru',
  useFileValues: 'Dosya Değerlerini Kullan',
  mergeKeywords: 'Anahtar Sözcükleri Birleştir',
  revert: 'Meta Veri Değişikliğini Geri Döndür',
  revertSelection: 'Seçimin Meta Veri Değişikliğini Geri Döndür',
  field: {
    rating: 'Puan',
    label: 'Renk etiketi',
    title: 'Başlık',
    caption: 'Açıklama',
    creator: 'Oluşturan',
    copyright: 'Telif hakkı',
    keywords: 'Anahtar sözcükler',
    eventName: 'Etkinlik adı',
    eventCast: 'Kadro',
    eventVenue: 'Mekân',
    eventCity: 'Etkinlik şehri',
    eventCountry: 'Etkinlik ülkesi'
  },
  owned: {
    rejected: 'Reddedildi',
    noStars: 'Yıldız yok',
    picked: '{rating} · Seçildi'
  },
  prompt: {
    newTitle: 'Yeni Özel Etiket',
    renameTitle: 'Özel Etiketi Yeniden Adlandır',
    name: 'Ad',
    placeholder: 'ör. Müşteri A',
    create: 'Oluştur'
  },
  deleteConfirm: '“{name}” özel etiketi silinsin mi?',
  deleteDetail: '{count, plural, =0 {} other {# fotoğraftan kaldırılır. }}Özel etiketler yalnızca katalogda tutulur; hiçbir dosya değiştirilmez.',
  menu: {
    customLabel: 'Özel Etiket',
    addToSelection: 'Seçime Ekle',
    removeFromSelection: 'Seçimden Kaldır',
    newWithSelection: 'Seçimle Yeni Özel Etiket…',
    resolve: 'Meta Veri Çakışmalarını Çöz',
    addNamed: '“{name}” Etiketini Seçime Ekle',
    removeNamed: '“{name}” Etiketini Seçimden Kaldır',
    rename: 'Yeniden Adlandır…',
    delete: 'Sil…'
  },
  panel: {
    labels: 'Özel Etiketler',
    labelsSelected: 'Özel Etiketler · {count, number} seçili',
    newLabel: 'Yeni özel etiket',
    newLabelEllipsis: 'Yeni özel etiket…',
    labelClickHint: 'Seçime eklemek için tıklayın, kaldırmak için ⌥ tuşuyla tıklayın',
    createLabel: 'Özel etiket oluştur…',
    sidecar: 'Yan dosya',
    willBeCreated: 'Oluşturulacak',
    sync: 'Eşzamanlama',
    needsDecision: 'Kararınız gerekiyor',
    pending: 'Bekliyor',
    inSync: 'Eşzamanlı',
    conflictsInSelected: 'Seçili {count, number} fotoğraftaki çakışmalar:',
    changedElsewhere: '{field} başka bir uygulamada değiştirildi',
    ckViewer: 'CK Viewer',
    sidecarFile: 'Yan dosya',
    keepCkValue: 'CK Değerini Koru',
    useFileValue: 'Dosya Değerini Kullan',
    merge: 'Birleştir',
    differ: '{field}: gömülü değer ile yan dosya farklı (yan dosya kullanılıyor)',
    embedded: 'Gömülü',
    useEmbedded: 'Gömülü Değeri Kullan',
    lastWrite: 'Son yazma {at} · {fields}'
  },
  settings: {
    labelName: '{label} etiketinin adı',
    conflictsSource: 'Meta veri çakışmaları',
    conflictsTitle: 'Yan dosya çakışmaları',
    conflictsCount: 'Çakışması olan {count, plural, other {# fotoğraf}}',
    conflictsDetail:
      'Bu alanlar CK Viewer’da da düzenlenirken başka bir uygulama XMP yan dosyasında bunları değiştirdi. Siz seçim yapana kadar üzerlerine yazılmaz. Her fotoğraf için denetçide ya da hepsi için burada karar verin.',
    showPhotos: 'Fotoğrafları Göster',
    colorNamesTitle: 'Renk etiketi adları',
    colorNames: 'XMP’ye yazılan adlar',
    colorNamesDetail:
      'XMP etiketi (xmp:Label) olarak yazılır ve yan dosyalar okunurken tanınır. Diğer uygulamalarınızın kullandığı adlarla eşleştirin, ör. Lightroom’un etiket kümesi. Bir adı değiştirmek, mevcut yan dosyalardaki etiketi yeniden yazar.',
    colorNameTaken: '“{name}” zaten başka bir renk için kullanılıyor.',
    customTitle: 'Özel etiketler',
    newLabel: 'Yeni Özel Etiket…',
    custom: 'Kendi etiketleriniz',
    customDetail:
      'Yalnızca katalogda saklanır (dosyalara hiçbir zaman yazılmaz). Denetçiden veya fotoğrafın bağlam menüsünden atayın; kenar çubuğundaki Özel Etiketler bölümüyle ya da “Özel etiket” akıllı albüm kuralıyla süzün.',
    noCustom: 'Henüz özel etiket yok.'
  }
} as const satisfies Translation<'metadata'>
