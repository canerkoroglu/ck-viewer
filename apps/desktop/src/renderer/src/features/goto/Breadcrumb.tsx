import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { FolderTargetDTO } from '@shared/contract'
import { getLocale, t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { cx } from '../../components/ui'
import { goFolderTarget } from './actions'

/** Toolbar title: a clickable breadcrumb (root › … › folder) for folder sources, the view label otherwise. */
export function Breadcrumb() {
  const nav = useApp((s) => s.nav)
  const queryLabel = useApp((s) => s.queryLabel)
  // Photos, not tiles: matches the sidebar counts even when stacks are collapsed (the status bar shows the tile count).
  const photos = useApp((s) => s.photos)
  const browse = nav.view === 'browse'
  const folder = browse && (nav.source.kind === 'folder' || nav.source.kind === 'root') ? nav.source : null
  // Primitive deps: the source object is re-created on every navigation, the effect keys on kind + id.
  const refKind = folder?.kind ?? null
  const refId = folder?.id ?? null
  const refKey = refKind ? `${refKind}:${refId}` : null
  const [target, setTarget] = useState<{ key: string; info: FolderTargetDTO } | null>(null)
  useEffect(() => {
    if (!refKind || refId === null) return
    const ref = { kind: refKind, id: refId }
    const key = `${refKind}:${refId}`
    let live = true
    const load = () =>
      void rpc('library.folderTarget', { ref })
        .then((info) => live && info && setTarget({ key, info }))
        .catch(logged('goto.breadcrumb'))
    load()
    const off = onEvent('library.changed', load)
    return () => {
      live = false
      off()
    }
  }, [refKind, refId])

  const crumbs = target && target.key === refKey ? target.info : null
  const title = queryLabel ?? nav.label
  return (
    // The free space of this flex-1 box stays a window drag area (the toolbar is the title bar); only the clickable
    // crumbs opt out.
    <div className="mx-2 flex min-w-0 flex-1 items-center text-[13px]" title={crumbs?.path ?? title}>
      {crumbs ? (
        <nav aria-label={t('goto.folderPath')} className="flex min-w-0 items-center">
          {crumbs.crumbs.map((c, i) => {
            const last = i === crumbs.crumbs.length - 1
            return (
              <span key={i} className={cx('flex items-center', last ? 'min-w-0' : 'shrink-[2] min-w-[24px]')}>
                {i > 0 && <ChevronRight size={12} className="mx-0.5 shrink-0 text-faint" />}
                <button
                  disabled={last}
                  aria-current={last ? 'location' : undefined}
                  onClick={() =>
                    goFolderTarget({ source: c.source, label: c.label, rootId: crumbs.rootId, ancestors: crumbs.ancestors.slice(0, Math.max(0, i - 1)) })
                  }
                  className={cx('truncate rounded px-1', last ? 'font-semibold text-fg' : 'no-drag text-muted hover:bg-elev hover:text-fg')}
                >
                  {c.label}
                </button>
              </span>
            )
          })}
        </nav>
      ) : (
        <span className="truncate font-semibold">{title}</span>
      )}
      {browse && <span className="ml-2 shrink-0 font-normal text-faint tabular">{photos.toLocaleString(getLocale())}</span>}
    </div>
  )
}
