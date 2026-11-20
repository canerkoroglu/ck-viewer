import type { Translation } from '../index'

export const search = {
  allPhotos: 'Tüm Fotoğraflar',
  quoted: '“{text}”',
  header: {
    semantic: 'Anlamsal arama',
    matches: '· {count} eşleşme',
    relevance: 'İlgililik',
    relevanceHint: 'Bu görüntü–metin benzerliğinin altındaki sonuçları gizle. Düşük değer daha çok ve daha gevşek eşleşme gösterir.',
    partial: '{total} fotoğrafın {indexed} tanesi dizinlendi — dizinleme sürdükçe sonuçlar artar',
    similarTo: '{count} fotoğrafa benzeyenler',
    similarPhotos: 'Benzer fotoğraflar',
    photos: '· {count} fotoğraf',
    rankedEmbedding: 'SigLIP 2 görüntü gömmelerine göre sıralandı (içerik ve kompozisyon)',
    rankedVisual: 'Algısal özet ve renge göre sıralandı (içeriğe duyarlı sonuçlar için anlamsal aramayı açın)',
    aiSimilarity: 'Yapay zekâ benzerliği',
    visualSimilarity: 'Görsel benzerlik',
    similarity: 'Benzerlik',
    similarityHint: 'Bundan daha az benzer fotoğrafları gizle.'
  },
  settings: {
    title: 'Anlamsal arama',
    intro:
      'Aradığınızı tarif edin (“sahilde çocuklar”, “gece kırmızı araba”, “Hund im Schnee”) ve içeriğe göre Benzerlerini Bul’u kullanın. Tamamen bu Mac’te, <link>{model}</link> ({license}) ile çalışır; hiçbir şey yüklenmez.',
    enable: 'Anlamsal aramayı etkinleştir',
    installedDesc: 'Model yüklü.',
    downloadDesc: 'Modeli ağ geçidi üzerinden bir kez indirir ({size}, {license}), ardından fotoğraflarınızı arka planda dizinler.',
    offline: 'Çevrimdışı mod açık — indirmek için Gizlilik’te kapatın.',
    installed: 'Yüklü',
    downloading: 'Model indiriliyor… %{percent}',
    notDownloaded: 'Model henüz indirilmedi.',
    downloadNow: 'Şimdi indir',
    indexing: 'Dizinleniyor: {total} fotoğrafın {indexed} tanesi',
    indexed: '{indexed} fotoğraf dizinlendi',
    defaultRelevance: 'Varsayılan ilgililik',
    defaultRelevanceDesc: 'Bu görüntü–metin benzerliğinin altındaki sonuçlar gizlenir. Her arama için sonuçların üstündeki sürgüyle ayarlayın.'
  },
  similarPhotos: 'Benzer Fotoğraflar',
  similarTo: '{count} Fotoğrafa Benzeyenler',
  findSimilar: 'Benzerlerini Bul',
  findSimilarShortcut: 'Benzerlerini Bul (S)',
  findSimilarTo: '{count} Fotoğrafın Benzerlerini Bul',
  findSimilarSelection: 'Seçimin Benzerlerini Bul',
  aiAvailable: 'Yapay zekâ benzerliği kullanılabilir',
  suggest: {
    semantic: '“{text}” için anlamsal ara',
    meaning: '“{text}” için anlama göre ara',
    indexed: '%{percent} dizinlendi',
    ai: 'YZ',
    downloading: 'Model indiriliyor…',
    turnOn: 'Ayarlar’dan açın'
  }
} as const satisfies Translation<'search'>
