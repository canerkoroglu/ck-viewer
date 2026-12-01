import type { Translation } from '../index'

export const ingest = {
  title: 'Fotoğrafları İçe Aktar',
  titleFrom: '“{name}” Kaynağından İçe Aktar',
  source: 'Kaynak',
  chooseFolder: 'Klasör Seç…',
  chooseSource: 'İçe aktarılacak klasörü seçin',
  noCards: 'Bağlı bir hafıza kartı veya kamera yok. Bir kart takın, kamerayı bağlayın ya da bir klasör seçin.',
  dest: 'Hedef',
  noDest: 'Hedef seçilmedi',
  choose: 'Seç…',
  change: 'Değiştir…',
  chooseDest: 'Fotoğrafların kopyalanacağı yeri seçin',
  destAdded: 'Bu klasör içe aktarmadan sonra arşivinize eklenecek.',
  folders: 'Alt klasörler',
  foldersHint: "Belirteçler: '{date:YYYY}, {date:YYYY-MM-DD}, {camera}, {make}'… Her şeyi doğrudan klasörün içine kopyalamak için boş bırakın.",
  rename: 'Dosyaları yeniden adlandır',
  renameHint: "Kapalıyken kameranın dosya adları korunur. Belirteçler: '{name}, {date:YYYYMMDD}, {time:HHmmss}, {camera}, {seq:4}'.",
  skipDuplicates: 'Daha önce aktarılanları atla',
  skipDuplicatesHint: 'Arşivde veya hedefte zaten bulunan dosyaları (aynı ad ve boyut) dışarıda bırakır.',
  backup: 'Ayrıca bir yedek klasörüne kopyala',
  backupHint: 'Aynı alt klasörlerle ikinci bir kopya, örneğin başka bir diskte.',
  chooseBackup: 'Yedek klasörünü seçin',
  eject: 'Bitince kartı çıkar',
  reading: 'Kart okunuyor…',
  summary:
    '{files, plural, other {# dosya}} ({size}): {copy, plural, =0 {içe aktarılacak yeni dosya yok} other {# dosya aktarılacak}} ({copySize}), {folders, plural, other {# klasöre}}; {inLibrary, number} dosya zaten arşivde, {atDest, number} dosya zaten hedefte.',
  range: 'Çekim: {from} – {to}',
  import: 'İçe Aktar',
  importCount: '{count, plural, other {# Dosyayı}} İçe Aktar',
  progress: '{done, number} / {total, number} kopyalandı',
  toast:
    '{copied, plural, other {# dosya}} içe aktarıldı ({size}){skipped, plural, =0 {} other {, # atlandı}}{failed, plural, =0 {} other {, # başarısız}}{ejected, select, yes {. Kart çıkarıldı.} other {}}',
  detected: '“{name}” kartı bağlandı',
  importEllipsis: 'İçe Aktar…'
} as const satisfies Translation<'ingest'>
