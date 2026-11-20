import type { Translation } from '../index'

export const trash = {
  title: 'Son Silinenler',
  emptyTitle: 'Son silinen bir şey yok',
  emptyBody:
    'CK Viewer’dan Çöp Sepeti’ne taşıdığınız fotoğraflar {days, number} gün boyunca burada görünür. Geri Koy, dosyayı puanı, etiketi, anahtar sözcükleri ve albümleriyle birlikte klasörüne geri getirir.',
  summary: 'Son {days, number} günde Çöp Sepeti’ne taşınan {count, plural, other {# fotoğraf}}',
  selected: ' · {count, number} seçili',
  putBack: 'Geri Koy',
  putBackCount: '{count, number} Fotoğrafı Geri Koy',
  showInTrash: 'Çöp Sepeti’nde Göster',
  removeFromList: 'Listeden Kaldır',
  listLabel: 'Son silinen fotoğraflar',
  daysLeft: '{count, plural, other {# gün kaldı}}',
  keywords: '{count, plural, other {# anahtar sözcük}}',
  albums: '{count, plural, other {# albüm}}',
  notInLibrary: 'arşivde değil',
  notInLibraryHint: 'Arşiv klasörü kaldırıldı; Geri Koy yalnızca dosyayı geri yükler',
  today: 'Bugün',
  yesterday: 'Dün',
  daysAgo: '{count, number} gün önce',
  conflictMessage: '“{name}” özgün klasöründe zaten var',
  conflictDetail: '{path}\n\nİkisini de Koru, fotoğrafı yeni bir adla (ör. “{suggested}”) onun yanına geri koyar.',
  keepBoth: 'İkisini de Koru',
  skip: 'Atla',
  accessMessage: 'CK Viewer, Çöp Sepeti’nin içine bakamıyor',
  accessDetail:
    'macOS, Çöp Sepeti’ni yalnızca Tam Disk Erişimi olan uygulamaların listelemesine izin verir. Sistem Ayarları › Gizlilik ve Güvenlik › Tam Disk Erişimi’nde CK Viewer’a izin verin — ya da dosyayı Finder’da kendiniz geri koyun (Çöp Sepeti’nde seçin › Dosya › Geri Koy) ve burada yeniden Geri Koy’a tıklayın: CK Viewer dosyayı yeniden bağlar ve puanını, etiketini, anahtar sözcüklerini ve albümlerini geri yükler.',
  openSystemSettings: 'Sistem Ayarları’nı Aç',
  showTrash: 'Çöp Sepeti’ni Göster',
  notFound: '“{name}” artık Çöp Sepeti’nde değil (sepet boşaltılmış olabilir)',
  itemError: '{name}: {error}',
  putBackOne: '“{name}” geri konsun',
  putBackMany: '{count, number} fotoğraf geri konsun',
  removed: '{count, number} öğe Son Silinenler’den kaldırıldı — dosyalar Çöp Sepeti’nde kalır'
} as const satisfies Translation<'trash'>
