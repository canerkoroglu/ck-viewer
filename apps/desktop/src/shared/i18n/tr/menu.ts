import type { Translation } from '../index'

export const menu = {
  app: {
    about: '{app} Hakkında',
    installUpdate: 'Dosyadan Güncelleme Yükle…',
    settings: 'Ayarlar…',
    services: 'Servisler',
    hide: '{app} Uygulamasını Gizle',
    hideOthers: 'Diğerlerini Gizle',
    showAll: 'Tümünü Göster',
    quit: '{app} Uygulamasından Çık'
  },
  file: {
    title: 'Dosya',
    addFolder: 'Klasör Ekle…',
    newCatalog: 'Yeni Katalog…',
    openCatalog: 'Katalog Aç…',
    openRecentCatalog: 'Son Kullanılan Kataloğu Aç',
    catalogSettings: 'Katalog Ayarları…',
    showCatalog: 'Kataloğu Finder’da Göster',
    goToFolder: 'Klasöre Git…',
    nextFolder: 'Sonraki Klasör',
    previousFolder: 'Önceki Klasör',
    enclosingFolder: 'Üst Klasör',
    import: 'İçe Aktar',
    importLightroom: 'Lightroom Kataloğundan (.lrcat)…',
    importCard: 'Karttan, Kameradan veya Klasörden…',
    importDigikam: 'digiKam Veritabanından…',
    importApplePhotos: 'Apple Fotoğraflar Arşivinden…',
    closeWindow: 'Pencereyi Kapat',
    exit: 'Çıkış',
    quit: 'Çık'
  },
  edit: {
    redo: 'Yinele',
    cut: 'Kes',
    copy: 'Kopyala',
    paste: 'Yapıştır',
    selectAll: 'Tümünü Seç',
    selectNone: 'Hiçbirini Seçme',
    find: 'Bul',
    findDuplicates: 'Kopyaları Bul…',
    rotateRight: 'Sağa Döndür',
    rotateLeft: 'Sola Döndür'
  },
  view: {
    title: 'Görüntü',
    grid: 'Izgara',
    list: 'Liste',
    timeline: 'Zaman Çizelgesi',
    map: 'Harita',
    toggleSidebar: 'Kenar Çubuğunu Aç/Kapat',
    toggleInspector: 'Denetçiyi Aç/Kapat',
    jobCenter: 'İş Merkezi',
    largerThumbnails: 'Daha Büyük Küçük Resimler',
    smallerThumbnails: 'Daha Küçük Küçük Resimler',
    slideshow: 'Slayt Gösterisi',
    quickLook: 'Hızlı Bakış',
    cycleTileStyle: 'Döşeme Stilini Değiştir',
    cyclePreviewPane: 'Önizleme Bölmesini Değiştir',
    stepThrough: 'Seçimde / Tümünde Gezin',
    viewDefaultAllFolders: 'Görüntü Seçeneklerini Tüm Klasörler İçin Varsayılan Yap',
    toggleFullScreen: 'Tam Ekranı Aç/Kapat',
    toggleDevTools: 'Geliştirici Araçlarını Aç/Kapat',
    reload: 'Yeniden Yükle'
  },
  window: {
    title: 'Pencere',
    minimize: 'Küçült',
    zoom: 'Yakınlaştır/Uzaklaştır',
    bringAllToFront: 'Tümünü Öne Getir'
  },
  help: {
    title: 'Yardım',
    tour: 'Tanıtım Turuna Katıl',
    shortcuts: 'Klavye Kestirmeleri',
    commandPalette: 'Komut Paleti',
    osmCopyright: 'OpenStreetMap Telif Hakkı'
  }
} as const satisfies Translation<'menu'>
