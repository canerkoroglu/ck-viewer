import type { Translation } from '../index'

export const dupes = {
  title: 'Kopyalar',
  sidebarSection: 'Temizlik',
  scanNow: 'Şimdi Tara',
  scanning: 'Taranıyor…',
  notDuplicates: 'Kopya Değil',
  mergeMetadata: 'Meta Verileri Birleştir',
  keepBestTrashOthers: 'En İyisini Tut, Diğerlerini Çöpe At',
  kind: {
    exact: 'Birebir kopyalar',
    size: 'Aynı boyut',
    content: 'Görsel kopyalar',
    near: 'Benzer çekimler'
  },
  hint: {
    exact: 'Bayt düzeyinde aynı dosyalar (BLAKE3 içerik özeti).',
    size: 'Aynı dosya boyutu ve piksel ölçüleri; içerik henüz doğrulanmadı ya da farklı.',
    content: 'Başka bir boyutta veya sıkıştırmada aynı resim (algısal özet + renk).',
    near: 'Birkaç an arayla çekilmiş, neredeyse aynı görünen kareler (yapay zekâ görüntü gömmeleri).',
    all: 'Her grubu gözden geçirin; en iyi kopya (en yüksek çözünürlük, en büyük dosya, en çok meta veri, en eski) tutulacak olarak seçilir.'
  },
  toast: {
    nothingToTrash: 'Çöp Sepeti’ne taşınacak bir şey yok — her fotoğraf tutuluyor',
    trashed:
      '{trashed, plural, other {# kopya}} Çöp Sepeti’ne taşındı, {groups, plural, one {grubun} other {# grubun}} en iyisi tutuldu{failed, plural, =0 {} other { — # tanesi başarısız}}',
    nothingToMerge: 'Birleştirilecek bir şey yok',
    merged: 'Meta veriler {count, plural, other {# tutulan fotoğrafa}} birleştirildi',
    notDuplicates: '{count, plural, one {Kopya değil olarak işaretlendi} other {# grup kopya değil olarak işaretlendi}}',
    scanned: '{count, plural, other {# kopya grubu}} bulundu'
  },
  view: {
    tabAll: 'Tümü',
    tabCount: '{label} {count, number}',
    hashingHint: 'Birebir kopyalar, özetleri çıkarılana kadar “Aynı boyut” olarak görünür',
    hashing: '{count, number} dosyanın özeti çıkarılıyor…',
    indexingHint: 'Benzer çekimler için görüntü gömmeleri gerekir',
    indexing: '{count, number} fotoğraf dizinleniyor…',
    scannedAt: 'Tarandı: {time}',
    scope: '{count, plural, other {Seçili # fotoğrafın}} kopyaları',
    showAll: 'Tüm kopyaları göster',
    canFree: '{size} alana kadar yer açılabilir.',
    forSelected: '{count, plural, other {Seçili # grup}} için:',
    forAll: '{count, plural, other {Tüm # grup}} için:',
    clearSelection: 'Seçimi temizle',
    selectLoaded: 'Yüklenenleri seç',
    looking: 'Kopyalar aranıyor…',
    none: 'Kopya bulunamadı',
    scanAgain: 'Yeniden Tara',
    noneOfSelection: 'Seçili fotoğrafların hiçbirinin arşivde kopyası yok.',
    noneBody:
      'Birebir kopyalar, aynı boyuttaki dosyalar, yeniden boyutlandırılmış veya yeniden kodlanmış kopyalar ve benzer çekimler bulunur bulunmaz burada görünür.',
    more: '{count, number} tane daha'
  },
  card: {
    fact: {
      dim: 'Ölçüler',
      size: 'Dosya boyutu',
      fmt: 'Biçim',
      taken: 'Çekim',
      mtime: 'Değiştirilme',
      folder: 'Klasör',
      name: 'Ad',
      rating: 'Puan',
      flags: 'Etiket / işaret',
      meta: 'Etiketler / albümler',
      sidecar: 'XMP yan dosyası'
    },
    pick: 'Seç',
    reject: 'Reddet',
    yes: 'Evet',
    no: 'Hayır',
    openHint: 'Grubu ızgarada göstermek için çift tıklayın',
    keeper: 'Tutulacak',
    bestKeep: 'En iyi · tut',
    offline: 'Çevrimdışı',
    similar: '{value, number, ::percent} benzer',
    identicalLook: 'aynı görünüm',
    bitsApart: '{count, plural, other {# bit fark}}',
    keptWhenResolving: 'Çözümlemede tutulur',
    keepThisOne: 'Bunun yerine bunu tut',
    select: 'Grubu seç',
    score: '{value, number, ::percent}',
    summary: '{count, plural, other {# fotoğraf}} · {size} · {freed} yer açar',
    showInGrid: 'Izgarada Göster',
    notDuplicatesHint: 'Bunlar farklı fotoğraflar; bir daha önerme',
    mergeHint: 'Puanı, etiketi, işaretleri, favoriyi, etiketleri ve albümleri tutulan fotoğrafa kopyala (yalnızca katalog, geri alınabilir)'
  },
  inspector: {
    hasDuplicates: 'Olası kopyaları var',
    review: 'Gözden Geçir'
  },
  menu: {
    ofSelection: 'Seçimin Kopyalarını Bul',
    ofPhoto: 'Bu Fotoğrafın Kopyalarını Bul'
  },
  settings: {
    autoScan: 'Kopyaları otomatik olarak bul',
    autoScanHint:
      'Yeni fotoğrafların özeti çıkarıldığında, küçük resimleri oluşturulduğunda veya dizinlendiğinde arka planda yeniden tarar. Siz onaylamadan hiçbir şey silinmez.',
    tolerance: 'Görsel kopya toleransı',
    toleranceHint:
      'Yeniden boyutlandırılmış veya yeniden kodlanmış bir kopyanın ne kadar farklı görünebileceği (64 bitlik algısal özette bit cinsinden). Yüksek değer daha çok eşleşme bulur, ama yanlış eşleşmeler de artar.',
    bits: '{count, plural, other {# bit}}',
    similarity: 'Benzer çekimler: benzerlik',
    similarityAria: 'Benzer çekimler benzerliği',
    similarityHint: 'Seri ve neredeyse aynı çekimler için yapay zekâ görüntü gömmesi benzerliği (anlamsal arama gerekir).',
    similarityValue: '{value, number, ::percent .0}',
    window: 'Benzer çekimler: zaman aralığı',
    windowAria: 'Benzer çekimler zaman aralığı',
    windowHint: 'Yalnızca birbirine bu süre içinde çekilmiş fotoğraflar benzer çekim sayılır.',
    minutes: '{n, number} dk',
    hours: '{n, number} sa',
    scan: 'Şimdi tara',
    scanHint: 'Arşivde tam bir kopya taraması çalıştır.'
  }
} as const satisfies Translation<'dupes'>
