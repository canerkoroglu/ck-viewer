import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { setting } from '../settings'
import { fold } from '../util'
import { dequeue, enqueue, startJob } from '../scheduler'
import { installModel, modelStatus } from '../models'
import { registerSourceCompiler, resolveSelection } from '../query'
import { log } from '../../node/log'
import { seedNamedFaces } from '../faces/seed'
import { embedFaces, indexNow, reindexPhotos } from '../faces/pipeline'
import { batchRefine, ensureActiveModel, recognize, scheduleRescore } from '../faces/recognize'
import { HQ, activeModel, confidence, getState, hqAvailable, setState, thresholds } from '../faces/state'
import { inTx, refreshClusters, refreshFaceCounts } from '../faces/people'
import { clusters, faceCount, faceItems, focusRows, people, person } from '../faces/queries'
import * as ops from '../faces/ops'
import { faceRegionsChanged, initFaceXmp, photosWithNamedFaces } from '../faces/xmp'
import { deleteAllFaceData } from '../faces/purge'
import { announce } from '../faces/notify'
import { dismissMerge, mergeSuggestions } from '../faces/merge-suggest'

/** People and faces — feature module (handlers + init). Pipeline in core/faces/*, vector math in the AI process. */

const OPEN_UNASSIGNED = `f.person_id IS NULL AND f.assignment IN ('none','suggested')`

function mustPerson(id: number) {
  const p = person(id)
  if (!p) throw new RpcError('NOT_FOUND', t('core.faces.personNotFound'))
  return p
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export const handlers: HandlerModule = {
  async 'people.summary'() {
    const one = (sql: string) => core.sql.val(sql) ?? 0
    const hq = modelStatus().find((m) => m.id === HQ)
    // Only ask for the Keychain-held key when face encryption is actually in use (avoids a macOS Keychain prompt otherwise).
    const probeKey = setting('faces.enabled') && setting('faces.encryptVectors')
    const stats = await core.ai
      .call<{ keyAvailable: boolean; foreignKey?: boolean; models: { model: string; total: number; encrypted: number }[] }>(
        'faces.stats',
        { probeKey },
        { timeoutMs: 5000 }
      )
      // AI process not running / busy: the summary shows without vector stats.
      .catch(() => null)
    const total = stats?.models.reduce((s, m) => s + m.total, 0) ?? 0
    const encrypted = stats?.models.reduce((s, m) => s + (m.encrypted ?? 0), 0) ?? 0
    const model = activeModel()
    const limits = thresholds(model)
    return {
      enabled: setting('faces.enabled'),
      people: one('SELECT count(*) AS n FROM people WHERE hidden = 0'),
      hiddenPeople: one('SELECT count(*) AS n FROM people WHERE hidden = 1'),
      unknownClusters: one('SELECT count(*) AS n FROM face_clusters WHERE ignored = 0 AND size >= 3'),
      suggestions: one(`SELECT count(*) AS n FROM faces f JOIN people pe ON pe.id = f.suggested_person_id WHERE f.assignment = 'suggested' AND pe.hidden = 0`),
      faces: one(`SELECT count(*) AS n FROM faces WHERE assignment <> 'ignored'`),
      unassigned: one(`SELECT count(*) AS n FROM faces f WHERE ${OPEN_UNASSIGNED}`),
      activeModel: model,
      hq: {
        enabled: setting('faces.highAccuracy'),
        installed: !!hq?.installed,
        installing: !!hq?.installing,
        progress: hq?.progress ?? null,
        bytes: hq?.bytes ?? 0,
        license: hq?.license ?? '',
        licenseUrl: hq?.licenseUrl ?? '',
        done: one(`SELECT count(*) AS n FROM faces WHERE embedder_id = '${HQ}' AND assignment <> 'ignored'`),
        total: one(`SELECT count(*) AS n FROM faces WHERE embedder_id IS NOT NULL AND assignment <> 'ignored'`),
        deferred: getState('hq.deferred') === '1'
      },
      encryption: {
        enabled: setting('faces.encryptVectors'),
        keyAvailable: !!stats?.keyAvailable,
        foreignKey: !!stats?.foreignKey,
        encrypted,
        plain: total - encrypted
      },
      acceptThreshold: confidence(limits.auto, model) ?? 0.8
    }
  },

  'people.list': ({ includeHidden }) => people(includeHidden ? '1' : 'pe.hidden = 0'),

  'people.get': ({ id }) => mustPerson(id),

  'people.search'({ text, limit }) {
    const q = fold(text)
    if (!q) return people('pe.hidden = 0', [], 'pe.photo_count DESC, pe.name COLLATE NOCASE', limit ?? 10)
    // Prefix matches first, then by photo count.
    return people("pe.name_fold LIKE ? ESCAPE '\\'", [`%${escapeLike(q)}%`], 'pe.hidden ASC, pe.photo_count DESC, pe.name COLLATE NOCASE', 200)
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)))
      .slice(0, limit ?? 10)
  },

  'people.clusters': ({ includeIgnored, minSize, limit }) =>
    clusters(includeIgnored ? 'c.size >= ?' : 'c.size >= ? AND c.ignored = 0', [minSize ?? 3], limit ?? 500),

  'people.cluster'({ id }) {
    const [c] = clusters('c.id = ?', [id], 1)
    if (!c) throw new RpcError('NOT_FOUND', t('core.faces.groupNotFound'))
    return { cluster: c, faces: faceItems('f.cluster_id = ?', [id], 'coalesce(f.quality, 0) DESC, f.id') }
  },

  'people.faces'({ personId, clusterId, unassigned, offset, limit }) {
    let where = OPEN_UNASSIGNED
    let params: unknown[] = []
    if (personId) {
      where = `f.person_id = ? AND f.assignment IN ('confirmed','auto')`
      params = [personId]
    } else if (clusterId) {
      where = 'f.cluster_id = ?'
      params = [clusterId]
    } else if (!unassigned) throw new RpcError('VALIDATION', 'personId, clusterId or unassigned required')
    return { total: faceCount(where, params), items: faceItems(where, params, 'p.taken_local DESC, f.id DESC', limit, offset) }
  },

  'people.suggestions'({ personId, offset, limit }) {
    const where = `f.suggested_person_id = ? AND f.assignment = 'suggested'`
    return { total: faceCount(where, [personId]), items: faceItems(where, [personId], 'f.match_score DESC, f.id', limit, offset) }
  },

  'people.reviewQueue'() {
    const rows = core.sql.all<{ id: number; name: string; cover_face_id: number | null; n: number; best: number | null }>(
      `SELECT pe.id, pe.name, pe.cover_face_id, count(*) AS n, max(f.match_score) AS best FROM faces f JOIN people pe ON pe.id = f.suggested_person_id
       JOIN photos p ON p.id = f.photo_id
       WHERE f.assignment = 'suggested' AND pe.hidden = 0 AND p.hidden = 0 GROUP BY pe.id ORDER BY n DESC, pe.name COLLATE NOCASE`
    )
    return rows.map((r) => ({ personId: r.id, name: r.name, coverFaceId: r.cover_face_id, count: r.n, maxConfidence: confidence(r.best) ?? 0 }))
  },

  'people.photoFaces': ({ photoId }) => faceItems(`f.photo_id = ? AND f.assignment <> 'ignored'`, [photoId], 'f.x', 100000, 0, 'all'),

  async 'people.create'({ name, faceIds }) {
    return mustPerson(await ops.createPerson(name, faceIds ?? []))
  },

  async 'people.update'({ id, ...rest }) {
    await ops.updatePerson(id, rest)
    return mustPerson(id)
  },

  'people.delete': ({ id }) => ops.deletePerson(id),

  async 'people.merge'({ ids, into }) {
    await ops.mergePeople(ids, into)
    return mustPerson(into)
  },

  async 'people.nameCluster'({ clusterId, name, personId, excludeFaceIds }) {
    return mustPerson(await ops.nameCluster(clusterId, { name, personId }, excludeFaceIds ?? []))
  },

  'people.ignoreCluster'({ clusterId, ignored }) {
    core.sql.q('UPDATE face_clusters SET ignored = ?, updated_at = ? WHERE id = ?').run(ignored ? 1 : 0, Date.now(), clusterId)
    announce()
  },

  async 'people.mergeClusters'({ ids, into }) {
    await ops.mergeClusters(ids, into)
    const [c] = clusters('c.id = ?', [into], 1)
    if (!c) throw new RpcError('NOT_FOUND', t('core.faces.groupNotFound'))
    return c
  },

  'people.mergeSuggestions': ({ personId, limit }) => mergeSuggestions(personId, limit ?? 20),

  'people.dismissMerge': ({ a, b }) => dismissMerge(a, b),

  async 'people.dropPhotos'({ personId, photoIds }) {
    mustPerson(personId)
    // Photos the background task hasn't reached yet are indexed now (first 50) so their faces can be assigned.
    await indexNow(photoIds.slice(0, 50)).catch((err: unknown) => log.warn('on-demand face indexing failed', String(err)))
    return ops.dropPhotos(personId, photoIds)
  },

  async 'people.assignFaces'({ faceIds, personId, name }) {
    return mustPerson(await ops.assignFaces(faceIds, { personId, name }))
  },

  'people.confirmFaces': ({ faceIds }) => ops.confirmFaces(faceIds),
  'people.rejectFaces': ({ faceIds, personId }) => ops.rejectFaces(faceIds, personId),
  'people.ignoreFaces': ({ faceIds, ignored }) => ops.ignoreFaces(faceIds, ignored),
  'people.acceptAbove': ({ personId, minConfidence }) => ops.acceptAbove(personId, minConfidence),

  async 'people.addFace'({ photoId, x, y, w, h, personId, name }) {
    if (!core.sql.q('SELECT 1 FROM photos WHERE id = ?').get(photoId)) throw new RpcError('NOT_FOUND', t('core.photo.notFound'))
    const box = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) }
    const now = Date.now()
    const id = inTx(() =>
      Number(
        core.sql
          .q(`INSERT INTO faces(photo_id, x, y, w, h, source, assignment, quality, created_at, updated_at) VALUES (?,?,?,?,?, 'manual', 'none', 0, ?, ?)`)
          .run(photoId, box.x, box.y, box.w, box.h, now, now).lastInsertRowid
      )
    )
    // Landmarks come from the detector on the box crop (template fallback) during embedding.
    try {
      await embedFaces(photoId, [id])
    } catch (err) {
      log.warn('manual face embedding failed', String(err))
    }
    if (personId || name) await ops.assignFaces([id], { personId, name })
    else {
      refreshFaceCounts([photoId], [])
      await recognize([id]).catch((err: unknown) => log.warn('recognition of manual face failed', { faceId: id, err: String(err) }))
      announce([photoId], true)
    }
    const [face] = faceItems('f.id = ?', [id], 'f.id', 1, 0, 'all')
    return face
  },

  async 'people.focus'({ ids }) {
    // Photos the background task hasn't reached yet are indexed now (first 24) so the culling view has faces.
    const missing = ids.slice(0, 24)
    if (missing.length) await indexNow(missing).catch((err: unknown) => log.warn('on-demand face indexing failed', String(err)))
    return focusRows(ids)
  },

  'people.reindex'({ sel }) {
    if (!setting('faces.enabled')) throw new RpcError('VALIDATION', t('core.faces.disabled'))
    return { queued: reindexPhotos(resolveSelection(sel)) }
  },

  'people.hqReindex'({ defer }) {
    setState('hq.deferred', defer ? '1' : null)
    if (defer) dequeue('faces_hq')
    else startHq()
  },

  async 'people.reindexUnreadable'() {
    if (!setting('faces.enabled')) throw new RpcError('VALIDATION', t('core.faces.disabled'))
    const faceIds = await core.ai.call<number[]>('faces.dropUnreadable', {}, { timeoutMs: 3600_000 })
    const photoIds = faceIds.length
      ? core.sql.col<number>('SELECT DISTINCT photo_id AS id FROM faces WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(faceIds))
      : []
    if (photoIds.length) reindexPhotos(photoIds)
    log.info('unreadable face vectors dropped for re-indexing', { faces: faceIds.length, photos: photoIds.length })
    return { faces: faceIds.length, photos: photoIds.length }
  },

  'people.deleteAllData': () => deleteAllFaceData()
}

// ---------------------------------------------------------------------------------------------------------------

function startHq(): void {
  if (!setting('faces.enabled') || !setting('faces.highAccuracy')) return
  void installModel(HQ)
    .then(async () => {
      enqueue('faces_hq', undefined, true)
      await ensureActiveModel()
    })
    .catch((err: unknown) => {
      log.warn('AuraFace install failed', String(err))
      core.emit('toast', { message: t('core.faces.hqDownloadFailed', { error: err instanceof Error ? err.message : String(err) }), kind: 'error' })
    })
}

let converting = false
async function convertVectors(): Promise<void> {
  if (converting) return
  converting = true
  // A single long AI call: there is no point in between where it could pause or stop.
  const job = startJob('faces_crypto', {
    label: t(setting('faces.encryptVectors') ? 'core.jobs.encryptingFaces' : 'core.jobs.decryptingFaces'),
    pausable: false,
    cancellable: false
  })
  try {
    const n = await core.ai.call<number>('faces.convert', { encrypt: setting('faces.encryptVectors') }, { timeoutMs: 3600_000 })
    log.info('face vectors converted', { n, encrypt: setting('faces.encryptVectors') })
  } catch (err) {
    log.warn('face vector conversion failed', String(err))
  } finally {
    job.end()
    converting = false
  }
}

let pruneTimer: NodeJS.Timeout | null = null
function schedulePrune(): void {
  clearTimeout(pruneTimer ?? undefined)
  pruneTimer = setTimeout(() => {
    pruneTimer = null
    const faceIds = core.sql.col('SELECT id FROM faces')
    const personIds = core.sql.col('SELECT id FROM people')
    refreshFaceCounts([], personIds)
    refreshClusters()
    void core.ai.call('faces.prune', { faceIds, personIds }).catch((err: unknown) => log.warn('face vector prune failed', String(err)))
    announce([], true)
  }, 10_000)
  pruneTimer.unref?.()
}

export function init(): void {
  initFaceXmp()

  registerSourceCompiler('cluster', (src) => {
    if (src.kind !== 'cluster') return {}
    const ids = core.sql.col('SELECT DISTINCT photo_id AS id FROM faces WHERE cluster_id = ?', src.id)
    return { rule: { field: 'ids', cmp: 'in', value: ids }, label: t('core.faces.unknownPerson') }
  })

  // Named faces from XMP regions (MWG / Microsoft Photo / ACDSee) seed recognition.
  core.hooks.on('metadata.written', ({ photoId, record }) => {
    if (record.regions.length) seedNamedFaces(photoId, record.regions)
  })

  core.hooks.on('photos.removed', () => schedulePrune())

  core.hooks.on('settings.changed', async ({ key, value }) => {
    switch (key) {
      case 'faces.enabled':
        if (value === true) {
          enqueue('faces')
          startHq()
          scheduleRescore()
        } else {
          dequeue('faces')
          dequeue('faces_hq')
        }
        break
      case 'faces.highAccuracy':
        if (value === true) startHq()
        else {
          dequeue('faces_hq')
          // Turning it on again asks again (Settings › Faces).
          setState('hq.deferred', null)
        }
        await ensureActiveModel()
        break
      case 'faces.preset':
      case 'faces.thresholds':
        scheduleRescore(100)
        setState('cluster.dirty', '1')
        break
      case 'faces.encryptVectors':
        void convertVectors()
        break
      case 'faces.writeXmpRegions':
        if (value === true) faceRegionsChanged(photosWithNamedFaces())
        break
    }
  })

  core.hooks.on('idle.tick', async () => {
    if (!setting('faces.enabled')) return
    // Root-level face toggles and late additions: insert missing work rows (cheap when nothing changed).
    enqueue('faces')
    if (setting('faces.highAccuracy')) enqueue('faces_hq')
    await ensureActiveModel().catch((err: unknown) => log.warn('active model check failed', String(err)))
    await batchRefine()
  })

  // Finish the model switch after restarts. A missing AuraFace is not fetched unasked: the app offers it (needed models).
  setTimeout(() => {
    if (hqAvailable()) startHq()
    void ensureActiveModel().catch((err: unknown) => log.warn('active model check failed', String(err)))
  }, 5000).unref?.()
}
