import type { Translation } from '../index'

export const ai = {
  vision: {
    panelTitle: '{mac, select, yes {Bu Mac’te} other {Bu PC’de}}',
    kind: {
      caption: 'Açıklama',
      detailed: 'Betimleme',
      ocr: 'Tanınan metin'
    },
    provenance: '{mac, select, yes {Bu Mac’te} other {Bu PC’de}} {model} (sürüm {version}) ile oluşturuldu · {date}. Hiçbir şey bilgisayarınızdan çıkmadı.',
    usedAsCaption: 'Açıklama olarak kullanıldı',
    dismiss: 'Yok Say',
    useAsCaption: 'Açıklama Olarak Kullan',
    describe: '{mac, select, yes {Bu Mac’te Betimle} other {Bu PC’de Betimle}}',
    describeAgain: 'Yeniden Betimle',
    recognize: 'Metni Tanı',
    recognizeAgain: 'Yeniden Tanı',
    menu: {
      describe: '{mac, select, yes {Bu Mac’te Betimle} other {Bu PC’de Betimle}}',
      ocr: 'Metni Tanı'
    },
    selectFirst: 'Önce fotoğraf seçin',
    notInstalled: 'Fotoğrafları betimlemek ve içlerindeki metni okumak için Ayarlar › Yapay Zekâ Modelleri’nden Florence-2 modelini yükleyin.',
    openSettings: 'Ayarları Aç',
    queuedCaption: '{count, plural, other {# fotoğraf}} betimleniyor…',
    queuedOcr: '{count, plural, other {# fotoğraftaki}} metin tanınıyor…',
    settings: {
      title: 'Açıklamalar ve metin tanıma',
      needsModel: 'Önce yukarıdan {name} modelini yükleyin.',
      captions: '{mac, select, yes {Fotoğrafları bu Mac’te betimle} other {Fotoğrafları bu PC’de betimle}}',
      captionsDesc:
        'Arka planda her fotoğraf için bir betimleme yazar. Betimlemeler aranabilir ve denetçide öneri olarak gösterilir; tek tıklamayla birini açıklama olarak kullanın.',
      detail: 'Betimleme uzunluğu',
      detailed: 'Paragraf',
      detailedDesc: 'Konular, ortam ve renkler hakkında birkaç cümle. Arama için en iyisi; fotoğraf başına yaklaşık 2 sn.',
      short: 'Tek cümle',
      shortDesc: 'Kısa bir açıklama. Fotoğraf başına yaklaşık 1,5 sn. Uzunluğu değiştirmek tüm fotoğrafları yeniden betimler.',
      ocr: 'Fotoğraflardaki metni tanı',
      ocrDesc:
        'Tabelaları, belgeleri, ekran görüntülerini ve etiketleri okur, böylece arama onları bulur; has:text araması metin içeren fotoğrafları listeler.',
      progress: 'İlerleme',
      progressDesc: '{captioned} betimlendi · {withText} metin içeriyor{pendingN, plural, =0 {} other { · {pending} bekliyor}}'
    }
  }
} as const satisfies Translation<'ai'>
