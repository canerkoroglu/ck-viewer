import { getLocale, t } from '@shared/i18n'
import { useCallback, useEffect, useState } from 'react'
import { Plus, Tag, Undo2 } from 'lucide-react'
import type { PhotoMetaStateDTO } from '@shared/contract/metadata'
import type { OwnedField } from '@shared/xmp-owned'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { baseName } from '../../lib/format'
import { Button, IconButton, Row, Section, cx } from '../../components/ui'
import { SidebarAction, SidebarItem, SidebarSection } from '../../components/Sidebar'
import type { InspectorProps } from '../types'
import { useSettings } from '../settings/useSettings'
import { run } from '../organize/data'
import { FIELD_LABEL, fmtOwned, labelMenu, newCustomLabel, resolveConflicts, revertSelection, setCustomLabel, useCustomLabels } from './data'

/** Custom labels on the focused photo / selection (RATE-05). */
export function CustomLabelsPanel({ detail, count }: InspectorProps) {
  const labels = useCustomLabels()
  const [on, setOn] = useState<number[]>([])
  const id = detail?.id ?? null
  const load = useCallback(() => {
    if (id !== null) void rpc('labels.ofPhoto', { id }).then(setOn).catch(logged('metadata.labelsOfPhoto'))
  }, [id])
  useEffect(() => {
    load()
    const offs = [onEvent('labels.changed', load), onEvent('photo.changed', (p) => id !== null && p.ids.includes(id) && load())]
    return () => offs.forEach((o) => o())
  }, [load, id])
  if (!detail) return null
  return (
    <Section
      title={count > 1 ? t('metadata.panel.labelsSelected', { count }) : t('metadata.panel.labels')}
      right={
        <IconButton label={t('metadata.panel.newLabel')} onClick={() => void newCustomLabel(true)} className="h-5 w-5">
          <Plus size={12} />
        </IconButton>
      }
    >
      {labels.length ? (
        <div className="flex flex-wrap gap-1">
          {labels.map((l) => {
            const active = count <= 1 && on.includes(l.id)
            return (
              <button
                key={l.id}
                aria-pressed={active}
                title={count > 1 ? t('metadata.panel.labelClickHint') : undefined}
                onClick={(e) => void setCustomLabel(l.id, count > 1 ? !e.altKey : !active)}
                className={cx(
                  'h-6 rounded-full border px-2 text-[12px]',
                  active ? 'border-accent bg-accent/25 text-fg' : 'border-line text-muted hover:text-fg'
                )}
              >
                {l.name}
              </button>
            )
          })}
        </div>
      ) : (
        <button className="text-[12px] text-accent hover:underline" onClick={() => void newCustomLabel(true)}>
          {t('metadata.panel.createLabel')}
        </button>
      )}
    </Section>
  )
}

/** META-02/05/06: sidecar status, conflicts with Keep / Use file / Merge, embedded-vs-sidecar differences, revert. */
export function XmpPanel({ detail, count }: InspectorProps) {
  const s = useSettings()
  const names = s?.['metadata.labelNames'] ?? null
  const [state, setState] = useState<PhotoMetaStateDTO | null>(null)
  const id = detail?.id ?? null
  const load = useCallback(() => {
    if (id !== null) void rpc('xmp.photoState', { id }).then(setState).catch(logged('metadata.xmpState'))
  }, [id])
  useEffect(() => {
    load()
    const off = onEvent('photo.changed', (p) => id !== null && p.ids.includes(id) && load())
    return off
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a changed sidecar state (written, resolved) is the refresh trigger
  }, [load, id, detail?.xmpState])
  if (!detail) return null
  const xmp = detail.xmpState
  const resolveOne = (action: 'keep' | 'file' | 'merge', field: OwnedField) =>
    void run(() => rpc('xmp.resolve', { sel: { include: [detail.id] }, action, field }))
  return (
    <Section title="XMP">
      <Row
        k={t('metadata.panel.sidecar')}
        v={detail.file?.sidecar ? baseName(detail.file.sidecar) : xmp === 'pending' ? t('metadata.panel.willBeCreated') : t('common.none')}
      />
      <Row
        k={t('metadata.panel.sync')}
        v={
          xmp === 'conflict'
            ? t('metadata.panel.needsDecision')
            : xmp === 'pending'
              ? t('metadata.panel.pending')
              : xmp === 'synced'
                ? t('metadata.panel.inSync')
                : '—'
        }
      />
      {count > 1 && (
        <div className="mt-2 flex flex-wrap gap-1">
          <span className="w-full text-[12px] text-muted">{t('metadata.panel.conflictsInSelected', { count })}</span>
          <Button size="sm" onClick={() => void resolveConflicts('keep')}>
            {t('metadata.keepCkValues')}
          </Button>
          <Button size="sm" onClick={() => void resolveConflicts('file')}>
            {t('metadata.useFileValues')}
          </Button>
          <Button size="sm" onClick={() => void resolveConflicts('merge', 'keywords')}>
            {t('metadata.mergeKeywords')}
          </Button>
        </div>
      )}
      {count <= 1 &&
        state?.conflicts.map((c) => (
          <div key={c.field} className="mt-2 rounded-md border border-warn/50 bg-warn/10 p-2 text-[12px]">
            <div className="mb-1 font-medium text-fg">{t('metadata.panel.changedElsewhere', { field: t(FIELD_LABEL[c.field]) })}</div>
            <Row k={t('metadata.panel.ckViewer')} v={fmtOwned(c.field, c.ck, names)} />
            <Row k={t('metadata.panel.sidecarFile')} v={fmtOwned(c.field, c.file, names)} />
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Button size="sm" onClick={() => resolveOne('keep', c.field)}>
                {t('metadata.panel.keepCkValue')}
              </Button>
              <Button size="sm" onClick={() => resolveOne('file', c.field)}>
                {t('metadata.panel.useFileValue')}
              </Button>
              {c.field === 'keywords' && (
                <Button size="sm" onClick={() => resolveOne('merge', c.field)}>
                  {t('metadata.panel.merge')}
                </Button>
              )}
            </div>
          </div>
        ))}
      {count <= 1 &&
        state?.differences.map((d) => (
          <div key={d.field} className="mt-2 rounded-md border border-line p-2 text-[12px]">
            <div className="mb-1 text-muted">{t('metadata.panel.differ', { field: t(FIELD_LABEL[d.field]) })}</div>
            <Row k={t('metadata.panel.embedded')} v={fmtOwned(d.field, d.embedded, names)} />
            <Row k={t('metadata.panel.sidecar')} v={fmtOwned(d.field, d.sidecar, names)} />
            <Button size="sm" className="mt-1.5" onClick={() => void run(() => rpc('xmp.useEmbedded', { id: detail.id, field: d.field }))}>
              {t('metadata.panel.useEmbedded')}
            </Button>
          </div>
        ))}
      {(count > 1 || state?.revert) && (
        <div className="mt-2">
          <Button size="sm" onClick={() => void revertSelection()}>
            <Undo2 size={12} />
            {count > 1 ? t('metadata.revertSelection') : t('metadata.revert')}
          </Button>
          {count <= 1 && state?.revert && (
            <div className="mt-1 text-[11px] text-faint">
              {t('metadata.panel.lastWrite', {
                at: new Date(state.revert.at).toLocaleString(getLocale()),
                fields: state.revert.fields.map((f) => (f in FIELD_LABEL ? t(FIELD_LABEL[f as OwnedField]) : f.replace(/^XMP-[^:]+:/, ''))).join(', ')
              })}
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

/** Sidebar "Labels": one row per custom label (source `label`); drop photos on a row to label them. */
export function LabelsSection() {
  const labels = useCustomLabels()
  return (
    <SidebarSection
      title={t('metadata.panel.labels')}
      actions={
        <IconButton label={t('metadata.panel.newLabel')} onClick={() => void newCustomLabel(false)} className="h-5 w-5">
          <Plus size={13} />
        </IconButton>
      }
    >
      {labels.map((l) => (
        <SidebarItem
          key={l.id}
          icon={<Tag size={13} />}
          tint="amber"
          label={l.name}
          count={l.count}
          source={{ kind: 'label', id: l.id }}
          onDropPhotos={(ids) => void run(() => rpc('labels.assign', { sel: { include: ids }, id: l.id, on: true }))}
          onContextMenu={() => void labelMenu(l)}
        />
      ))}
      {!labels.length && <SidebarAction icon={<Plus size={14} />} label={t('metadata.panel.newLabelEllipsis')} onClick={() => void newCustomLabel(false)} />}
    </SidebarSection>
  )
}
