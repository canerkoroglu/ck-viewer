import type { Translation } from '../index'

export const stacks = {
  kind: {
    raw_jpeg: 'RAW + JPEG',
    burst: 'Seri çekim',
    manual: 'Yığın'
  },
  badge: {
    title: '{label} · {count, number} fotoğraf — {open, select, true {daralt} other {genişlet}} (G)',
    aria: '{label} yığını, {count, number} fotoğraf, {open, select, true {daralt} other {genişlet}}',
    rawJpeg: 'RAW+JPG'
  },
  menu: {
    showBoth: 'Hem RAW Hem JPEG’i Göster (Tüm Yığın Üyeleri)',
    expandAll: 'Görünümdeki Tüm Yığınları Genişlet',
    collapseAll: 'Görünümdeki Tüm Yığınları Daralt',
    summary: '{rawJpeg, number} RAW+JPEG çifti · {burst, number} seri çekim · {manual, number} elle',
    settings: 'Yığın Ayarları…',
    button: 'Yığınlar (RAW+JPEG, seri çekimler)',
    collapse: 'Yığını Daralt',
    expand: 'Yığını Genişlet',
    open: 'Yığını Aç',
    cull: 'Bu Yığını Ayıkla…',
    setCover: 'Yığın Kapağı Yap',
    remove: 'Yığından Kaldır',
    unstack: 'Yığını Dağıt',
    stack: 'Yığın Yap',
    stackMany: '{count, number} Fotoğrafı Yığın Yap'
  },
  navSettings: 'Ayarlar',
  selectTwo: 'Yığın yapmak için en az iki fotoğraf seçin',
  settings: {
    title: 'Yığınlar',
    rescanned: '{count, plural, other {# yığın}}',
    finding: 'Bulunuyor…',
    findNow: 'Yığınları şimdi bul',
    collapse: 'Izgarada yığınları daralt',
    collapseHint:
      'Her yığın için tek döşeme (kapak). Kapalıyken hem RAW hem JPEG ve her seri çekim karesi gösterilir. Daraltılmış bir döşemedeki puan, işaret ve işlemler yalnızca kapağa uygulanır — her fotoğraf üzerinde işlem yapmak için yığını genişletin (rozetine tıklayın veya G’ye basın).',
    collapseToggle: 'Yığınları daralt',
    rawJpeg: 'RAW+JPEG çiftlerini yığın yap',
    rawJpegHint: 'Aynı klasörde aynı adı taşıyan bir RAW ve bir JPEG/HEIC tek yığın olur. Her dosya kendi puanını korur (Lightroom uyumlu).',
    bursts: 'Seri çekimleri yığın yap',
    burstsHint:
      'Aynı fotoğraf makinesinden ardışık, benzer çekimler (veya bir iPhone seri çekimi). En net kare — yüz bulunduysa yüz ve göz odağına göre — kapak olur.',
    burstGap: 'Seri çekim aralığı',
    burstGapHint: 'Bir seri çekimin iki karesi arasındaki en uzun süre.',
    seconds: '{n, number} sn',
    inLibrary: 'Bu arşivde',
    inLibraryValue: '{rawJpeg, number} RAW+JPEG · {burst, number} seri çekim · {manual, number} elle',
    cover: 'RAW+JPEG kapağı',
    coverJpeg: 'JPEG / HEIC',
    coverJpegHint: 'Fotoğraf makinesinin işlediği görüntü: hızlı gösterilir, makinede gördüğünüzle aynıdır.',
    coverRaw: 'RAW',
    coverRawHint: 'Ham dosya (desteklendiği yerde sensör verisinden çözülür).'
  }
} as const satisfies Translation<'stacks'>
