import type { SmartAlbumDTO } from '@shared/contract/tags'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { promptText } from '../organize/data'
import { builtinTarget, renameSaved, savedTarget, type SavedRef, type SavedSearch, type SearchTarget } from './saved'

/** Saved-search persistence (`search.saved` setting + backing smart albums) and opening. */

export async function loadSaved(): Promise<SavedSearch[]> {
  return (await rpc('settings.getAll', {}))['search.saved']
}

async function storeSaved(list: SavedSearch[]): Promise<void> {
  await rpc('settings.set', { key: 'search.saved', value: list })
}

/** Browse a target: navigation resets search + filters, so they are applied after it. */
export function openTarget(target: SearchTarget): void {
  const st = useApp.getState()
  st.go({ view: 'browse', source: target.source, label: target.label })
  st.setFilters(target.rules)
  st.setSearch(target.text)
}

/** Resolve a reference now (relative rules use the current date / latest import) and open it. */
export async function openSaved(ref: SavedRef): Promise<void> {
  const st = useApp.getState()
  try {
    if (ref.kind === 'user') {
      // Without the smart-album list the stored source + filters + text are opened instead.
      const [list, smart] = await Promise.all([loadSaved(), rpc('smart.list', {}).catch(logged<SmartAlbumDTO[]>('goto.openSaved.smartList', []))])
      const s = list.find((x) => x.id === ref.id)
      if (!s) return st.toast(t('goto.savedGone'), 'error')
      return openTarget(savedTarget(s, new Set(smart.map((x) => x.id))))
    }
    const lastImport = ref.key === 'unrated_last_import' ? await rpc('find.lastImport', {}) : null
    const target = builtinTarget(ref, { now: new Date(), lastImport, people: [] })
    if (!target) return st.toast(ref.key === 'unrated_last_import' ? t('goto.nothingImported') : t('goto.unavailable'), 'error')
    openTarget(target)
  } catch (e) {
    toastError(e, 'goto.openSaved')
  }
}

/** True when the grid shows something worth saving (a browse view). */
export const canSaveSearch = (): boolean => useApp.getState().nav.view === 'browse'

/**
 * Save the current source + filters + search text under a name. Representable states also become a smart
 * album (so they show in the sidebar and stay editable in the rule builder); others keep the raw state.
 */
export async function saveCurrentSearch(): Promise<void> {
  const st = useApp.getState()
  if (!canSaveSearch()) return st.toast(t('goto.openToSave'))
  const source = st.nav.source
  const rules = st.filters
  const text = st.search.trim()
  const name = (
    await promptText({
      title: t('goto.saveTitle'),
      label: t('goto.saveName'),
      initial: (text || st.queryLabel || st.nav.label).slice(0, 80),
      okLabel: t('common.save')
    })
  )?.trim()
  if (!name) return
  try {
    const conv = await rpc('smart.fromQuery', { spec: { source, rules: rules ?? undefined, text: text || undefined } })
    const smartId = conv.note === null ? (await rpc('smart.save', { name, rule: conv.rule })).id : null
    const entry: SavedSearch = { id: crypto.randomUUID(), name, smartId, source, rules, text, createdAt: Date.now() }
    await storeSaved([...(await loadSaved()), entry])
    st.toast(smartId === null ? t('goto.saved', { name }) : t('goto.savedSmart', { name }), 'success')
  } catch (e) {
    toastError(e, 'goto.saveSearch')
  }
}

export async function renameSavedSearch(s: SavedSearch, name: string): Promise<void> {
  const n = name.trim()
  if (!n || n === s.name) return
  try {
    await storeSaved(renameSaved(await loadSaved(), s.id, n))
    if (s.smartId !== null) {
      // The backing smart album may have been deleted from the sidebar meanwhile: only the saved search is renamed.
      const smart = await rpc('smart.get', { id: s.smartId }).catch(() => null)
      if (smart) await rpc('smart.save', { id: smart.id, name: n, rule: smart.rule })
    }
  } catch (e) {
    toastError(e, 'goto.renameSaved')
  }
}

export async function deleteSavedSearch(s: SavedSearch): Promise<boolean> {
  const st = useApp.getState()
  const choice = await native('dialog.confirm', {
    message: t('goto.deleteConfirm', { name: s.name }),
    detail: s.smartId !== null ? t('goto.deleteDetail') : undefined,
    buttons: [t('common.delete'), t('common.cancel')],
    destructive: true
  })
  if (choice !== 0) return false
  try {
    await storeSaved((await loadSaved()).filter((x) => x.id !== s.id))
    // Already deleted (from the sidebar) is fine: the saved search is what the user asked to remove.
    if (s.smartId !== null) await rpc('smart.delete', { id: s.smartId }).catch(() => undefined)
    st.toast(t('goto.deleted', { name: s.name }))
    return true
  } catch (e) {
    toastError(e, 'goto.deleteSaved')
    return false
  }
}
