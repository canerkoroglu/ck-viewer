import type { Translation } from '../index'

export const privacy = {
  groupTitle: 'Gizli Fotoğraflar',
  lockHidden: 'Gizli fotoğrafları kilitle',
  lockHiddenDescTouchId:
    'Gizli’yi açmak Touch ID (veya Mac’inizin parolasını) ister. Ayrıldığınızda, ekranı kilitlediğinizde ya da Mac uyuduğunda yeniden kilitlenir.',
  lockHiddenDesc: 'Gizli’yi açmak Mac’inizin oturum açma parolasını ister. Ayrıldığınızda, ekranı kilitlediğinizde ya da Mac uyuduğunda yeniden kilitlenir.',
  unavailable: 'Bu Mac’te kilitlemek için oturum açma parolası veya Touch ID yok.',
  lockedTitle: 'Gizli fotoğraflar kilitli',
  lockedBody: 'Gizli fotoğraflarınızı görmek için kilidi açın. O zamana kadar aramalarda, albümlerde ve haritada da görünmezler.',
  unlockTouchId: 'Touch ID ile Aç',
  unlock: 'Kilidi Aç',
  usePassword: 'Bunun yerine parola kullan',
  notAuthenticated: 'Kilit açılmadı: kimlik doğrulama iptal edildi veya başarısız oldu.'
} as const satisfies Translation<'privacy'>
