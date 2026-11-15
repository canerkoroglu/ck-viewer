import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { setting } from '../settings'
import { notifyOrganize } from '../tags-api'
import { importKeywords } from '../tags/keywords'
import { tagHandlers } from '../tags/tag-handlers'
import { albumHandlers } from '../tags/album-handlers'
import { smartHandlers } from '../tags/smart-handlers'
import { dateHandlers } from '../tags/date-handlers'

/** Tags, albums, smart albums, date shift — feature module (handlers + init). Handlers live in core/tags/*-handlers.ts. */

export const handlers: HandlerModule = { ...tagHandlers, ...albumHandlers, ...smartHandlers, ...dateHandlers }

interface RevRow {
  user_rev: number
  xmp_synced_rev: number
}

/** XMP/IPTC keywords → tags whenever metadata is (re-)read. Catalog edits not yet synced always win. */
function onMetadata(photoId: number, keywords: string[], hierarchical: string[]): void {
  const p = core.sql.get<RevRow>('SELECT user_rev, xmp_synced_rev FROM photos WHERE id = ?', photoId)
  if (!p) return
  // With sidecar sync the sidecar mirrors the catalog once synced; otherwise only untouched photos import (META-06).
  const clean = p.user_rev === 0 || (setting('metadata.writePolicy') === 'sidecar' && p.xmp_synced_rev >= p.user_rev)
  if (!clean) return
  const r = core.sql.tx(() => importKeywords(core.sql.db, photoId, keywords, hierarchical, true))
  if (r.added || r.removed) notifyOrganize('tags')
}

export function init(): void {
  core.hooks.on('metadata.written', ({ photoId, record }) => onMetadata(photoId, record.keywords, record.hierarchical))
}
