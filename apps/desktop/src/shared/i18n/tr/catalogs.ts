import type { Translation } from '../index'

export const catalogs = {
  defaultName: 'Varsayılan Katalog',
  problem: {
    missing: '“{name}” kataloğuna ulaşılamıyor.',
    missingDetail: 'Katalog klasörü bulunamadı. Harici bir diskteyse diski bağlayıp yeniden deneyin.',
    newer: '“{name}” kataloğu CK Viewer’ın daha yeni bir sürümüyle oluşturulmuş.',
    newerDetail: 'Bu sürüm ({version}) verilerinizi riske atmadan bu kataloğu açamaz. Kataloğu açmak için CK Viewer’ı güncelleyin.',
    network: '“{name}” kataloğu bir ağ biriminde.',
    networkDetail:
      'Kataloglar bu Mac’e bağlı bir diskte (dahili, USB veya Thunderbolt) olmalıdır. Ağ paylaşımları katalog veritabanını bozabilir. Katalog klasörünü yerel bir diske kopyalayıp oradan açın.',
    defaultFolder: 'Bu, varsayılan kataloğun klasörü.',
    defaultFolderDetail: 'Bunun yerine Dosya › Son Kullanılan Kataloğu Aç menüsünden varsayılan kataloğu seçin.',
    exists: 'Orada “{name}” adlı bir dosya ya da klasör zaten var.',
    existsDetail: 'Yeni katalog için başka bir ad veya konum seçin.',
    notCatalog: '“{name}” bir CK Viewer kataloğu değil.',
    notCatalogDetail: 'Bir .ckcatalog klasörü (ya da içindeki catalog.sqlite dosyasını) seçin.',
    unreadable: '“{name}” kataloğu okunamıyor.'
  },
  lock: {
    held: '“{name}” kataloğu başka bir CK Viewer kopyasında açık.',
    heldDetail: 'Önce diğer kopyadan çıkın (işlem {pid}): bir katalog aynı anda yalnızca tek bir yerde açık olabilir.',
    foreign: '“{name}” kataloğu “{host}” üzerinde kullanımda.',
    foreignDetail:
      '“{host}” kataloğu en son {since} tarihinde açık tuttuğunu bildirdi. CK Viewer orada artık çalışmıyorsa (örneğin disk uygulamadan çıkılmadan çıkarıldıysa) kataloğu burada açabilirsiniz.',
    overrideWarning: 'Başka bir Mac’te gerçekten hâlâ açık olan bir kataloğu açmak ona zarar verebilir.'
  },
  boot: {
    retry: 'Yeniden Dene',
    openDefault: 'Varsayılan Kataloğu Aç',
    openAnyway: 'Yine de Aç',
    quit: 'Çık'
  },
  switch: {
    confirm: '“{name}” kataloğuna geçilsin mi?',
    detail: 'CK Viewer kataloğu açmak için yeniden başlar. Bu katalogdaki arka plan işleri, kataloğu yeniden açtığınızda kaldığı yerden sürer.',
    button: 'Geç ve Yeniden Başlat'
  },
  new: {
    title: 'Yeni Katalog',
    defaultName: 'CK Kataloğu',
    create: 'Oluştur',
    nameLabel: 'Katalog adı:',
    confirm: '“{name}” kataloğu oluşturulup ona geçilsin mi?',
    detail:
      '{folder}\n\nYeni katalog boş başlar: yeniden başlatmadan sonra klasör ekleyin. Fotoğraflarınızla birlikte başka bir Mac’e götürmek için kataloğu harici diskte fotoğrafların yanına koyun.',
    cachesInside: 'Küçük resimleri ve önizlemeleri katalog klasöründe tut (taşınabilir)',
    createAndSwitch: 'Oluştur ve Yeniden Başlat'
  },
  open: {
    title: 'Katalog Aç',
    button: 'Aç',
    filter: 'CK Viewer katalogları'
  },
  settings: {
    title: 'Kataloglar',
    current: 'Açık katalog',
    intro:
      'Katalog, CK Viewer’ın fotoğraflarınız hakkında bildiği her şeyi tutar: klasörler, puanlar, etiketler, albümler, kişiler, yedekler ve önbellekler. Fotoğraf dosyalarınız olduğu yerde kalır. Farklı koleksiyonlar için ayrı kataloglar tutabilir ya da bir kataloğu harici diskte fotoğraflarının yanına koyup her Mac’te kullanabilirsiniz.',
    location: 'Konum',
    volume: {
      internal: 'Bu Mac',
      removable: '“{label}” harici diski',
      network: '“{label}” ağ birimi',
      unknown: '“{label}” diski'
    },
    caches: 'Küçük resimler ve önizlemeler',
    cachesInside: 'Katalog klasöründe tutuluyor (taşınabilir)',
    cachesLocal: 'Bu Mac’te tutuluyor',
    cachesDefault: 'Ayarlar › Bakım › Önbellek konumu',
    backups: 'Yedekler',
    reveal: 'Finder’da Göster',
    known: 'Kataloglar',
    knownHint: 'Geçiş yapmak CK Viewer’ı diğer katalogla yeniden başlatır.',
    currentBadge: 'Açık',
    unavailable: 'Ulaşılamıyor',
    switch: 'Geç…',
    forget: 'Listeden Kaldır',
    newCatalog: 'Yeni Katalog…',
    openCatalog: 'Katalog Aç…',
    portableTitle: 'Taşınabilir kataloglar',
    portable:
      'Katalogla aynı diskteki arşiv klasörleri, disk başka bir yola ya da başka bir Mac’e bağlandığında yeniden bulunur. Diğer disklerdeki klasörler disklerinin kimliğiyle eşleştirilir; bulunamayan klasörler siz yerlerini gösterene kadar çevrimdışı görünür.',
    faceKeys:
      'Yüz verileri bu Mac’in Anahtar Zinciri’nde saklanan bir anahtarla şifrelenir. Başka bir Mac’te isimler ve yüz atamaları korunur, ancak yüz eşleştirme için orada yeniden dizinleme gerekir (Ayarlar › Yüzler bunu önerir).'
  },
  status: {
    label: 'Katalog: {name}',
    open: 'Katalog ayarları'
  }
} as const satisfies Translation<'catalogs'>
