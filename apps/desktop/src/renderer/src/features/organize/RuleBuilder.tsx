import { useEffect, useMemo, useState } from 'react'
import type { RuleNode } from '@shared/query'
import { t } from '@shared/i18n'
import { errMessage, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet } from '../../components/ui'
import { toast, useAlbums, useOverlay, useTags, type SmartDraft } from './data'
import { GroupEditor } from './RuleGroupEditor'
import { forEditor, prune } from './rules'

/** Smart album editor (UI_UX §4.9): nested all/any groups over RULE_FIELDS with a live preview count. */

export function SmartEditor({ draft }: { draft: SmartDraft }) {
  const close = () => useOverlay.getState().set('smart', null)
  const [name, setName] = useState(draft.name)
  const [rule, setRule] = useState<RuleNode>(() => forEditor(draft.rule))
  const [parent, setParent] = useState<number | null>(draft.parentAlbumId)
  const [count, setCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data: tags } = useTags()
  const { data: albums } = useAlbums()
  const effective = useMemo(() => prune(rule) ?? { op: 'and' as const, rules: [] }, [rule])

  // Debounced live preview count; a failing rule shows its error in the footer and blocks Save.
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void rpc('query.open', { spec: { source: { kind: 'builtin', key: 'all' }, rules: effective } })
        .then((r) => {
          void rpc('query.close', { queryId: r.queryId }).catch(logged('organize.smart.previewClose'))
          if (alive) {
            setCount(r.total)
            setError(null)
          }
        })
        .catch((e) => {
          if (!alive) return
          setCount(null)
          setError(errMessage(e))
        })
    }, 300)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [effective])

  const save = async () => {
    setSaving(true)
    try {
      const r = await rpc('smart.save', { id: draft.id, name: name.trim() || t('organize.smart.fallbackName'), rule: effective, parentAlbumId: parent })
      close()
      toast(draft.id ? t('organize.smart.updated', { name: r.name }) : t('organize.smart.created', { name: r.name }), 'success', true)
      useApp.getState().go({ view: 'browse', source: { kind: 'smart', id: r.id }, label: r.name })
    } catch (e) {
      // Shown in the sheet footer; the editor stays open so nothing typed is lost.
      setError(errMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet
      title={draft.id ? t('organize.smart.editTitle') : t('organize.smart.newTitle')}
      onClose={close}
      width={760}
      footer={
        <>
          <div className="mr-auto self-center text-[13px] text-muted" aria-live="polite">
            {error ? <span className="text-err">{error}</span> : count === null ? t('organize.smart.counting') : t('organize.smart.livePreview', { count })}
          </div>
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={saving || !!error} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex items-center gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('organize.name')}
          className="flex-1"
          aria-label={t('organize.smart.nameAria')}
          autoFocus
        />
        <select
          value={parent ?? ''}
          onChange={(e) => setParent(e.target.value ? Number(e.target.value) : null)}
          className="h-7 rounded-md border border-line bg-bg px-1 text-[13px]"
          aria-label={t('organize.smart.folderAria')}
        >
          <option value="">{t('organize.smart.noFolder')}</option>
          {albums
            .filter((a) => a.kind === 'folder')
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </div>
      {draft.note && <div className="mb-2 rounded-md bg-warn/15 px-2 py-1 text-[12px] text-warn">{draft.note}</div>}
      <GroupEditor node={rule} onChange={setRule} depth={0} tags={tags} albums={albums} />
    </Sheet>
  )
}
