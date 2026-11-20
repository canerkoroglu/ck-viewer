import type { Translation } from '../index'

export const cull = {
  sidebarSection: 'Ayıklama',
  sidebarItem: 'Seç ve Reddet',
  navStack: 'Ayıklama yığını',
  picks: 'Seçilenler',
  header: {
    back: 'Izgaraya dön (Esc)',
    progress: '{reviewed, number} / {total, number} gözden geçirildi',
    picks: '{count, plural, other {# seçilen}}',
    rejects: '{count, plural, other {# reddedilen}}',
    onlyUnreviewed: 'Yalnızca gözden geçirilmemişler',
    autoAdvance: 'Otomatik ilerle',
    finish: 'Bitir…'
  },
  empty: {
    title: 'Ayıklanacak bir şey yok',
    body: 'Bu görünümde fotoğraf yok. Önce bir klasör, albüm veya arama seçin.'
  },
  position: '{index, number} / {total, number}',
  finish: {
    paused: 'Ayıklama duraklatıldı',
    allReviewed: 'Tüm fotoğraflar gözden geçirildi',
    reviewed: 'Gözden geçirilen',
    reviewedValue: '{reviewed, number} / {total, number}',
    picks: 'Seçilenler',
    rejects: 'Reddedilenler',
    skipped: 'Atlananlar',
    showPicks: 'Seçilenleri göster',
    trashRejects: 'Reddedilenleri çöpe at…',
    review: 'Gözden geçirilmemiş {count, number} fotoğrafı incele',
    keepCulling: 'Ayıklamaya devam et',
    startOver: 'Baştan başla',
    note: 'İşaretler siz ilerledikçe kaydedilir. “Reddedilenleri çöpe at”, reddedilen bir RAW+JPEG çiftinin RAW (veya JPEG) eşini de taşır; herhangi bir şey taşınmadan önce onayınız istenir.'
  },
  focus: {
    barHint: 'Odak (Laplace netliği)',
    percent: '{value, number, ::percent}',
    sharpness: 'Netlik',
    faces: 'Yüzler',
    checking: 'Yüzler denetleniyor…',
    noFaces: 'Yüz yok — görüntünün netliğine göre karar verin.',
    level: {
      none: 'henüz ölçülmedi',
      blurry: 'bulanık görünüyor',
      whole: 'tüm görüntü'
    }
  },
  keys: {
    pick: 'Seç',
    reject: 'Reddet',
    skip: 'Atla',
    back: 'Geri',
    rate: 'Puanla',
    zoom: '%100',
    unflag: 'İşareti kaldır',
    undo: 'Geri Al'
  },
  stage: {
    mark: {
      pick: 'Seçildi',
      reject: 'Reddedildi',
      skip: 'Atlandı'
    },
    zoomHint: 'Burayı %100 yakınlaştırmak için tıklayın (Z)',
    video: 'Video',
    zoomed: '%100',
    stackHint: 'Bu yığındaki her fotoğrafı gözden geçir',
    cullStack: '{label} · {count, number} — Bu yığını ayıkla'
  },
  menu: {
    start: 'Bunları Ayıkla…',
    startMany: 'Bu {count, number} Fotoğrafı Ayıkla…'
  },
  toast: {
    noRejects: 'Çöp Sepeti’ne taşınacak reddedilen fotoğraf yok',
    trashed: '{trashed, number} fotoğraf Çöp Sepeti’ne taşındı{failed, plural, =0 {} other { (# tanesi başarısız)}}'
  }
} as const satisfies Translation<'cull'>
