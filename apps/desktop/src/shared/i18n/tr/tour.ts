import type { Translation } from '../index'

export const tour = {
  label: 'Tur',
  skip: 'Turu atla',
  skipShortcut: 'Turu atla (Esc)',
  stepOf: 'Adım {n} / {total}',
  steps: {
    look: {
      title: 'Yakından bakın',
      body: 'Boşluk, ızgaranın üzerinde Hızlı Bakış’ı açar; Return veya çift tıklama tam görüntüleyiciyi açar. Ok tuşları gezinir, ⇧ seçimi genişletir.'
    },
    rate: {
      title: 'Puanlayın ve ayıklayın',
      body: '0–5 yıldız verir, P seçer, X reddeder, U işareti kaldırır, 6–9 renk etiketi ekler — ızgarada, Hızlı Bakış’ta ve görüntüleyicide.'
    },
    search: {
      title: 'Her şeyi arayın',
      body: 'Sözcükler, kişiler, yerler ve tarihler — ya da rating:>=4 year:2025 gibi kurallar. Arama bu Mac’te çalışır.'
    },
    goto: {
      title: 'Herhangi bir klasöre gidin',
      body: 'Oraya atlamak için bir klasör adının bir kısmını yazın veya bir yol yapıştırın. ⌥↑ / ⌥↓ klasörler arasında gezinir, ⌥← üst klasöre gider.'
    },
    people: {
      title: 'Kişiler ve yerler',
      body: 'Yüzler bu Mac’te tanınır ve kişilere göre gruplanır; Harita fotoğrafların nerede çekildiğini gösterir.'
    },
    safety: {
      title: 'Neler güvende',
      body: 'Yan dosyalar, katalog yedekleri, çevrimdışı mod ve bugünkü ağ istekleri bir bakışta. Silinen fotoğraflar 30 gün boyunca Son Silinenler’de kalır.'
    }
  },
  keys: { space: 'Boşluk', enter: 'Return' }
} as const satisfies Translation<'tour'>
