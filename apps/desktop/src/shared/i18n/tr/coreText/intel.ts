export const coreIntel = {
  llm: {
    fields: {
      date: 'Çekim tarihi (yalnızca ay)',
      camera: 'Kamera modeli',
      tags: 'Etiketleriniz',
      text: 'Başlık ve açıklama',
      place: 'Yer adları',
      gps: 'GPS koordinatları',
      people: 'Kişi adları',
      filename: 'Dosya adları (klasörler hariç)'
    },
    purpose: {
      analyze: 'Seçili fotoğrafları analiz et',
      ask: 'Arşiviniz hakkında soru sorun',
      describeCaption: 'Fotoğrafları betimle (açıklama)',
      describeDetailed: 'Fotoğrafları betimle (ayrıntılı)',
      suggestTags: 'Etiket öner',
      summarizeCollection: 'Bir koleksiyonu özetle',
      summarizeSelection: 'Seçili fotoğrafları özetle',
      test: 'Bağlantıyı test et',
      rewrite: 'Bir aramayı yeniden yaz'
    },
    consent: {
      question: 'Sorunuz',
      chatHistory: 'Sorunuz ve bu sohbetteki önceki mesajlar',
      lookups: 'Modelin arşiv sorgularına verilen yanıtlar: fotoğraf sayıları, fotoğraf kimlikleri ve yalnızca burada listelenen alanlar',
      collectionNames: 'Sorguladığı albüm ve etkinliklerin adları (açıklamalar gibi maskelenir)',
      tagVocabulary: 'Arşivinizdeki etiket adları ({count, number})',
      collectionStats: 'Yalnızca burada listelenen alanlardan oluşturulan koleksiyon istatistikleri (sayılar, tarih aralığı, en sık değerler)',
      testPrompt: 'Sabit bir test istemi (“OK diye yanıt ver”)',
      searchText: 'Arama metniniz',
      today: 'Bugünün tarihi',
      tagNames: 'Etiket adları ({count, number})',
      placeNames: 'Yer adları ({count, number})',
      withCount: '{label} ({count, number})'
    },
    result: {
      nothingSent: 'Hiçbir şey gönderilmedi',
      noPhotoAvailable: 'Seçili fotoğrafların hiçbiri kullanılamıyor (çevrimdışı, eksik veya video)',
      noPhotoOnline: 'Seçili fotoğrafların hiçbiri kullanılamıyor (çevrimdışı veya eksik)',
      analyzed: '{count, plural, other {# fotoğraf}} analiz edildi{capTotal, plural, =0 {} other { (# fotoğrafın ilk {max, number} tanesi)}}',
      run: '{done, number} tamamlandı{failed, plural, =0 {} other {, # başarısız}}{skipped, plural, =0 {} other {, # atlandı}}{capTotal, plural, =0 {} other { (# fotoğrafın ilk {max, number} tanesi)}}',
      tagSuggestions: '{message}; {count, plural, other {# etiket önerisi}} eklendi',
      summarySaved: 'Özet kaydedildi',
      summaryReady: 'Özet hazır',
      testCancelled: 'İptal edildi; hiçbir şey gönderilmedi',
      testConnected: '{model} modeline bağlanıldı: “{reply}”',
      askGaveUp: 'İzin verilen adım sayısı içinde aramayı bitiremedim. Daha belirli bir soru deneyin.',
      assistantResults: 'Asistan sonuçları'
    },
    steps: {
      searched: '“{label}” arandı: {count, number} sonuç',
      searchedAll: 'Tüm fotoğraflarda arandı: {count, number} sonuç',
      counted: '{count, number} fotoğraf sayıldı (ölçüt: {field})',
      countedLabel: '{count, number} fotoğraf sayıldı (ölçüt: {field}, “{label}”)',
      people: '{count, number} kişi listelendi',
      places: '{count, number} yer listelendi',
      tags: '{count, number} etiket listelendi',
      albums: '{count, number} albüm listelendi',
      events: '{count, number} etkinlik listelendi',
      showed: '{count, number} fotoğraf gösterildi'
    },
    undo: {
      useDescription: 'Yapay Zekâ Betimlemesini Açıklama Olarak Kullan'
    },
    errors: {
      busy: 'Başka bir yapay zekâ isteği sürüyor',
      visionOff: '{name} için görme özelliği kapalı',
      visionOffSummary: '{name} için görme özelliği kapalı; fotoğraflar olmadan özetleyin',
      visionOffRewrite: '{name} için görme özelliği kapalı; eklenen fotoğrafları kaldırın',
      disabled: '{name} devre dışı',
      offline: 'Çevrimdışı mod açık. Yapay zekâ sağlayıcılarını kullanmak için Ayarlar › Gizlilik’ten kapatın.',
      providerNotFound: 'Yapay zekâ sağlayıcısı bulunamadı',
      providerMissing: 'Sağlayıcı bulunamadı',
      invalidSealedKey: 'Geçersiz mühürlü anahtar',
      answerExpired: 'Bu yanıt artık kullanılamıyor; fotoğrafları yeniden analiz edin',
      askFirst: 'Önce bir soru sorun',
      stopped: 'Durduruldu',
      noAnswer: 'Yanıt yok',
      descriptionNotFound: 'Betimleme bulunamadı',
      folderExpired: 'Klasör seçiminin süresi doldu; hedefi yeniden seçin',
      noTags: 'Önce birkaç etiket oluşturun: öneriler yalnızca mevcut etiketlerinizi kullanır',
      collectionNotFound: 'Koleksiyon bulunamadı',
      nothingToSummarize: 'Özetlenecek fotoğraf yok',
      noAttachedPhoto: 'Eklenen fotoğrafların hiçbiri kullanılamıyor (çevrimdışı, eksik veya video)'
    },
    endpoint: {
      required: 'Bu sağlayıcı için bir uç nokta URL’si gerekli',
      invalidUrl: 'Geçersiz URL',
      protocol: 'Yalnızca http(s) uç noktaları desteklenir',
      credentials: 'Kimlik bilgilerini URL’ye değil, API anahtarı alanına yazın',
      https: 'Bulut uç noktaları HTTPS kullanmalıdır'
    },
    provider: {
      unexpectedAnthropic: 'Anthropic’ten beklenmeyen yanıt',
      unexpectedGemini: 'Gemini’den beklenmeyen yanıt',
      unexpected: 'Sağlayıcıdan beklenmeyen yanıt',
      blocked: 'İstek sağlayıcı tarafından engellendi ({reason})',
      refused: 'Sağlayıcı reddetti: {reason}',
      empty: 'Sağlayıcı boş bir yanıt döndürdü',
      noJson: 'Yanıt JSON içermiyordu',
      badJson: 'Yanıt bozuk JSON içeriyordu',
      badFormat: 'Yanıt beklenen biçimde değildi',
      emptySearch: 'Sağlayıcı boş bir arama döndürdü',
      hintKey: 'API anahtarını denetleyin',
      hintEndpoint: 'uç nokta URL’sini ve model adını denetleyin',
      hintRateLimit: 'istek sınırına ulaşıldı'
    }
  },
  importers: {
    jobs: {
      import: 'İçe Aktar',
      importFrom: 'İçe aktarılıyor: {app}'
    },
    progress: {
      reading: 'Katalog okunuyor…',
      matching: '{count, number} fotoğraf eşleştiriliyor…',
      applying: 'Uygulanıyor…',
      applyingCount: 'Uygulanıyor… {done, number} / {total, number}',
      creatingAlbums: 'Albümler oluşturuluyor…',
      scanning: 'Fotoğraflar arşivinin orijinalleri taranıyor… şimdiye kadar {count, number} fotoğraf',
      done: 'Bitti'
    },
    libraryFolder: 'İçe aktarılan: {app}',
    untitled: 'Adsız',
    notes: {
      digikamAlbums:
        'digiKam albümleri diskteki klasörlerdir, bu yüzden albüm olarak yeniden oluşturulmaz; etiketler, puanlar, renk etiketleri ve yüzler içe aktarılır.',
      virtualCopies: '{count, plural, other {# sanal kopya}} atlandı (ana kopyanın dosyasını paylaşırlar).',
      smartCollections: '{count, plural, other {# akıllı koleksiyon}} atlandı (kurallar Lightroom’a özgüdür; bunları akıllı albüm olarak yeniden oluşturun).',
      notDownloaded:
        '{count, plural, other {# fotoğraf}} indirilmemiş: “Mac Saklama Alanını Optimize Et” açıkken orijinalleri yalnızca iCloud’da durur. Fotoğraflar › Ayarlar › iCloud’da “Orijinalleri bu Mac’e indir”i açıp yeniden içe aktarın.',
      applePhotosTrashed: 'Son Silinenler’deki {count, plural, other {# fotoğraf}} atlandı.',
      applePhotosShared: 'Paylaşılan albümlerdeki {count, plural, other {# fotoğraf}} atlandı.',
      applePhotosReferenced:
        '{count, plural, other {# başvurulan fotoğraf}} Fotoğraflar arşivinin dışında duruyor: klasörleri arşivinizdeyse dosya adı, tarih ve boyuta göre eşleştirilir.',
      applePhotosAlbumsSkipped: '{count, plural, other {# paylaşılan veya akıllı albüm}} atlandı.',
      applePhotosEditedFaces: 'Kırpılmış fotoğraflardaki {count, plural, other {# adlandırılmış yüz}} atlandı (konumları düzenlenmiş sürüme göredir).'
    },
    errors: {
      notLightroom: 'Lightroom Classic kataloğu (.lrcat) değil',
      notDigikam: 'digiKam veritabanı (digikam4.db) değil',
      notApplePhotos: 'Apple Fotoğraflar arşivi değil (macOS 10.15 veya sonrasından .photoslibrary)',
      noOriginals: 'Bu Fotoğraflar arşivinin bu Mac’te orijinaller klasörü yok',
      fullDiskAccess:
        'macOS, CK Viewer’ın bu dosyayı okumasına izin vermiyor. Sistem Ayarları › Gizlilik ve Güvenlik › Tam Disk Erişimi’nden izin verip yeniden deneyin.',
      fileNotFound: 'Katalog dosyası bulunamadı',
      cannotRead: 'Katalog okunamıyor ({error}). Diğer uygulama ona yazıyorsa uygulamayı kapatıp yeniden deneyin.',
      tokenExpired: 'Dosya erişim izninin süresi doldu; kataloğu yeniden seçin',
      notCatalog: 'Katalog dosyası değil',
      runNotFound: 'İçe aktarma işlemi bulunamadı',
      busy: 'Başka bir içe aktarma sürüyor',
      running: 'Bir içe aktarma sürüyor',
      previewExpired: 'Bu önizlemenin süresi doldu; kataloğu yeniden seçin',
      cancelled: 'İptal edildi; şimdiye kadar uygulanan değişiklikler geri alınabilir',
      nothingToUndo: 'Bu içe aktarmada geri alınacak bir şey kalmadı'
    }
  },
  geo: {
    jobs: {
      geocode: 'Yerler bulunuyor',
      downloadPack: 'Çevrimdışı harita indiriliyor: {name}',
      geotagGpx: 'GPX’ten konum ekleniyor'
    },
    undo: {
      setLocation: '{count, plural, one {Konumu Ayarla} other {# Fotoğrafın Konumunu Ayarla}}',
      removeLocation: '{count, plural, one {Konumu Kaldır} other {# Fotoğrafın Konumunu Kaldır}}',
      revertLocation: 'Konumu Geri Döndür',
      geotagGpx: '{count, plural, one {GPX’ten Fotoğrafa Konum Ekle} other {GPX’ten # Fotoğrafa Konum Ekle}}'
    },
    attribution: 'GeoNames (geonames.org) verilerini içerir, CC BY 4.0',
    packs: {
      downloaded: '“{name}” çevrimdışı haritası indirildi',
      cancelled: '“{name}” çevrimdışı haritasının indirilmesi iptal edildi',
      incomplete: '“{name}” çevrimdışı haritası eksik ({reason})',
      itemsFailed: '{count, number} öğe başarısız oldu'
    },
    gpx: {
      notGpx: 'GPX dosyası değil',
      malformed: 'XML olarak okunamıyor',
      tooLarge: '{mb, number} MB’den büyük',
      unreadable: 'Okunamadı',
      noTimes: 'Zaman bilgisi olan iz noktası yok: fotoğraflarla eşleşmesi için GPX kayıtlarında zaman damgası gerekir',
      expired: 'İz kayıtları artık yüklü değil; GPX dosyalarını yeniden seçin',
      badZone: 'Bilinmeyen saat dilimi: {zone}'
    },
    errors: {
      noPhotos: 'Hiç fotoğraf seçilmedi',
      packsOffline: 'Çevrimdışı mod açık. Harita bölgelerini indirmek için Ayarlar › Gizlilik’ten kapatın.',
      zoomRange: 'En düşük yakınlaştırma en yüksek yakınlaştırmayı aşmamalıdır',
      emptyArea: 'Boş alan',
      areaTooLarge: 'Bu alan tek bir çevrimdışı harita için çok büyük; daha küçük bir alan veya daha düşük bir yakınlaştırma seçin',
      packBusy: 'Başka bir çevrimdışı harita indiriliyor',
      packNotFound: 'Çevrimdışı harita bulunamadı',
      onlineSearchOff: 'Çevrimiçi yer arama kapalı. Ayarlar › Haritalar ve Yerler’den açın.',
      onlineSearchOffline: 'Çevrimdışı mod açık: çevrimiçi yer arama kullanılamıyor.'
    }
  },
  search: {
    jobs: {
      embed: 'Anlamsal arama için dizinleniyor',
      labels: 'Etiketler öneriliyor'
    },
    sources: {
      semantic: '“{text}”',
      similarMany: '{count, number} fotoğrafa benzer',
      similarOne: 'Benzer: {name}',
      photoFallback: 'fotoğraf {id}'
    },
    semantic: {
      installed: 'Anlamsal arama modeli yüklendi; fotoğraflar arka planda dizinleniyor',
      installFailed: 'Anlamsal arama modeli indirilemedi: {error}'
    },
    models: {
      downloadFailed: 'Model indirilemedi: {error}',
      tokenExpired: 'Dosya erişim izninin süresi doldu; dosyayı yeniden seçin'
    },
    rules: {
      unsupported: 'Desteklenmeyen kural: {field} {cmp}',
      tooDeep: 'Kurallar çok derin iç içe'
    },
    errors: {
      noThumbnail: 'Fotoğrafın henüz küçük resmi yok; birazdan yeniden deneyin',
      semanticOff: 'Anlamsal arama kapalı. Ayarlar → Anlamsal arama’dan açın.'
    }
  },
  vision: {
    jobs: {
      describe: 'Fotoğraflar bu bilgisayarda betimleniyor',
      ocr: 'Metin tanınıyor',
      ocrTask: 'Fotoğraflardaki metinler tanınıyor'
    },
    result: {
      failed: '{count, plural, other {# fotoğraf}} işlenemedi: {error}'
    },
    errors: {
      notInstalled: 'Önce Ayarlar › Yapay Zekâ Modelleri’nden Florence-2 modelini yükleyin.',
      noImages: 'İşlenecek fotoğraf yok (videolar atlanır).'
    }
  }
} as const
