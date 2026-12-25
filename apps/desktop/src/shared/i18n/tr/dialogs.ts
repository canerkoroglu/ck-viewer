import type { Translation } from '../index'

export const dialogs = {
  addFolder: {
    title: 'Arşive klasör ekle'
  },
  privacy: {
    unlockReason: 'gizli fotoğrafları göstermek',
    enableReason: 'gizli fotoğraf kilidini etkinleştirmek',
    disableReason: 'gizli fotoğraf kilidini kapatmak'
  },
  photosLibrary: {
    title: 'Bir Apple Fotoğraflar arşivi seçin',
    filter: 'Fotoğraflar Arşivi'
  },
  trash: {
    message: '{count, plural, other {# dosya}} ({size}) Çöp Sepeti’ne taşınsın mı?',
    more: '… ve {count, number} tane daha',
    detail:
      'Özgün dosyalar ve XMP yan dosyaları sistemin Çöp Sepeti’ne taşınır ve katalogdan kaldırılır. Son Silinenler bunları 30 gün saklar: Geri Koy, dosyaları puanları, etiketleri, anahtar sözcükleri ve albümleriyle birlikte geri yükler.',
    confirm: 'Çöp Sepeti’ne Taşı'
  },
  cache: {
    chooseTitle: 'Önbellek için bir klasör seçin',
    chooseMessage: 'Seçtiğiniz klasörün içinde “{folder}” adlı bir klasör oluşturulur.'
  },
  offline: 'Çevrimdışı mod açık',
  download: {
    wrongFile: '{url} adresindeki dosya beklenen dosya değil (SHA-256 denetimi başarısız)',
    noAnswer: '{host} yanıt vermedi',
    unreachable: '{host} adresine ulaşılamıyor ({code})'
  },
  consent: {
    sendTextCloud: 'Metin {provider} sağlayıcısına gönderilsin mi?',
    sendPhotosCloud: '{count, plural, other {# fotoğraf}} {provider} sağlayıcısına gönderilsin mi?',
    sendLocal: 'Fotoğraflar yerel sağlayıcıya ({provider}) gönderilsin mi?',
    localNote: 'Bu uç nokta bilgisayarınızda ya da yerel ağınızda. Bu sağlayıcı için yalnızca bir kez sorulur.',
    send: 'Gönder',
    allowSession: 'Bu oturum boyunca {provider} sağlayıcısına yalnızca metin içeren isteklere izin ver',
    provider: 'Sağlayıcı: {name} ({locality, select, cloud {bulut} other {yerel}} · {host})',
    purpose: 'Amaç: {purpose}',
    requests: 'İstek sayısı: {count, number}',
    willBeSent: 'Gönderilecekler:',
    notSent: 'Gönderilmeyecekler:',
    images: '{count, plural, other {# fotoğraf}}; JPEG olarak, en fazla {maxEdge} px, gömülü tüm meta veriler kaldırılmış',
    egressNote: 'Her istek Ayarlar › Yapay Zekâ Sağlayıcıları › Giden veri günlüğü’ne kaydedilir.',
    neverSent: {
      paths: 'Dosya yolları ve klasör adları',
      faces: 'Yüz kırpımları veya yüz verileri',
      keys: 'Kataloğunuz veya diğer sağlayıcıların API anahtarları'
    },
    errors: {
      expired: 'İznin süresi doldu; işlemi yeniden çalıştırın',
      scope: 'İzin bu isteği kapsamıyor',
      images: 'İzin görüntü göndermeyi kapsamıyor'
    }
  },
  llm: {
    plainHttp: 'Şifrelenmemiş HTTP’ye yalnızca yerel uç noktalar için izin verilir',
    timedOut: '{seconds, number} sn sonra zaman aşımı'
  },
  update: {
    devBuild: 'Yalnızca yüklü uygulamada kullanılabilir: bu bir geliştirme derlemesi (paketlenmemiş), bu yüzden değiştirilecek bir uygulama paketi yok.',
    unavailable: 'Dosyadan Güncelleme Yükle kullanılamıyor',
    pickTitle: 'CK Viewer Güncellemesini Dosyadan Yükle',
    pickMessage: 'İndirdiğiniz CK Viewer .dmg veya .zip dosyasını seçin.',
    pickFilter: 'CK Viewer güncellemesi (.dmg, .zip)',
    notInstalled: 'Güncelleme yüklenmedi',
    unexpected: 'Beklenmeyen bir sorun oluştu: {error}\n\nYüklü uygulama değiştirilmedi.',
    prompt: {
      how: 'CK Viewer kapanır, “{bundle}” paketini {next} sürümüyle değiştirir (mevcut uygulama Çöp Sepeti’ne gider) ve yeniden açılır. Arşiviniz ve ayarlarınız korunur.',
      signed: 'İmzalayan: {signer}\nGatekeeper: {gatekeeper}',
      update: 'CK Viewer {current} sürümünden {next} sürümüne güncellensin mi?',
      install: 'Güncellemeyi Yükle',
      same: 'Bu dosya, şu anda kullandığınız CK Viewer {next} sürümünü içeriyor. Yeniden yüklensin mi?',
      reinstall: 'Yeniden Yükle',
      older: 'Bu dosya daha eski bir sürüm içeriyor: CK Viewer {next} (kullandığınız sürüm: {current}). Eski sürüme geçilsin mi?',
      olderNote: 'Eski bir sürüm, daha yeni bir sürümün yükselttiği bir arşivi açamayabilir.',
      downgrade: '{version} Sürümüne Geç'
    },
    teamId: 'Ekip Kimliği {team}',
    errors: {
      plist: 'Uygulamanın Info.plist dosyası okunamadı:\n{output}',
      noBundle: 'CK Viewer bir uygulama paketinden çalışmıyor.',
      translocated:
        'macOS, CK Viewer’ın bu kopyasını geçici ve salt okunur bir konumdan çalıştırıyor (App Translocation; doğrudan indirilenlerden açılan uygulamalar için kullanılır). CK Viewer’ı Uygulamalar klasörüne taşıyın, oradan açın ve yeniden deneyin.',
      notWritable:
        'CK Viewer kendini “{folder}” klasöründe değiştiremiyor: kullanıcı hesabınızın oraya yazma izni yok (klasör bir yöneticiye ait ya da salt okunur bir diskte olabilir). CK Viewer’dan çıkın ve yeni sürümü Finder’da o klasöre sürükleyin (gerektiğinde yönetici parolası sorulur).',
      unsigned:
        'CK Viewer’ın bu kopyası bir Developer ID ile imzalanmamış (geçici imzalı ya da imzasız bir derleme), bu yüzden güncellemeyi doğrulamak için bir geliştirici kimliği yok. Yeni sürümü Uygulamalar klasörüne sürükleyerek yükleyin.',
      noBundleId: 'CK Viewer’ın bu kopyasının paket tanımlayıcısı okunamadı.',
      dmgOpen: 'Disk görüntüsü açılamadı:\n{output}',
      dmgEmpty: 'Disk görüntüsünde açılabilecek bir birim yok.',
      zipExtract: 'ZIP arşivi açılamadı:\n{output}',
      wrongFile: 'İndirdiğiniz CK Viewer .dmg veya .zip dosyasını seçin (“{file}” değil).',
      noApp: 'Dosyada uygulama yok. İndirdiğiniz “{name}” .dmg veya .zip dosyasını seçin.',
      manyApps: 'Dosyada {count, number} uygulama var ({apps}); yalnızca “{name}” bekleniyordu.',
      otherApp: 'Dosyada “{name}” değil, “{found}” var.',
      signature: 'Bu dosyadaki uygulama kod imzası denetiminden geçemedi (hasar görmüş veya değiştirilmiş olabilir):\n{output}',
      noDeveloperId: 'Bu dosyadaki uygulama bir Developer ID ile imzalanmamış.',
      otherTeam:
        'Bu dosyadaki uygulama, CK Viewer’ın bu kopyasından (Ekip Kimliği {current}) farklı bir geliştirici (Ekip Kimliği {team}) tarafından imzalanmış.',
      notApple: 'Bu dosyadaki uygulama, {team} ekibine Apple tarafından verilmiş bir sertifikayla imzalanmamış.',
      otherBundleId: 'Dosyada CK Viewer ({expected}) değil, farklı bir uygulama ({found}) var.',
      noBundleIdFound: 'paket tanımlayıcısı yok',
      version: 'Bu dosyadaki uygulamanın sürümü (“{version}”) okunamadı.',
      gatekeeper: 'macOS Gatekeeper bu dosyadaki uygulamayı reddediyor: {reason}.',
      copy: 'Yeni sürüm, yüklü uygulamanın yanına kopyalanamadı:\n{output}',
      copySignature: 'Kopyalanan uygulama kod imzası denetiminden geçemedi:\n{output}'
    },
    spctl: {
      accepted: 'kabul edildi',
      unnotarized: 'Developer ID ile imzalanmış ancak Apple tarafından onaylanmamış (notarize edilmemiş)',
      noSignature: 'kullanılabilir bir kod imzası yok',
      development: 'Developer ID ile değil, yalnızca geliştirme için imzalanmış',
      untrusted: 'imzası güvenilir değil',
      rejectedSource: 'reddedildi ({source})',
      rejectedExit: 'reddedildi (çıkış kodu {code})'
    },
    helper: {
      notQuit: 'CK Viewer kapanmadığı için güncelleme yüklenmedi.',
      trashFailed: 'Mevcut uygulama Çöp Sepeti’ne taşınamadığı için güncelleme yüklenmedi.',
      kept: 'Yeni sürüm yerine taşınamadı; yüklü sürüm korundu.',
      inTrash: 'Yeni sürüm yerine taşınamadı ve önceki uygulama Çöp Sepeti’nde ({trash}) duruyor: onu Çöp Sepeti’nden geri koyun.'
    }
  }
} as const satisfies Translation<'dialogs'>
