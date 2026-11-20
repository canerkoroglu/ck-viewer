import { rm } from 'node:fs/promises'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { ProxyStatusDTO } from '@shared/types'
import { core } from '../ctx'
import { absPath, locateOnline } from '../photos'
import type { Playable } from '../../media/decode'
import type { HelperTranscode, HelperVideo } from '../../media/imageio'
import { log } from '../../node/log'
import { contentTag, proxyCache } from './cache'

/** Playback of videos and Live Photo motion files: Chromium-playable originals, else H.264 proxies transcoded on demand. */

type Part = 'media' | 'live'

/** Playable stream, or the proxy state while a playable copy is being prepared (main answers 202). */
export type PlayableAsset = { path: string; mime: string } | { pending: ProxyStatusDTO }

interface VideoSource {
  path: string
  ext: string
  playable: Playable
  /** Proxy file name; changes with the source content. */
  name: string
}

interface ProxyJob {
  progress: number
  promise: Promise<string>
}

interface MotionFileRow {
  rel_path: string
  name: string
  ext: string
  size: number
  mtime_ms: number
}

const proxyJobs = new Map<string, ProxyJob>()
const proxyErrors = new Map<string, string>()
const motionPlayable = new Map<string, Playable>()
let progressHooked = false

const jobKey = (id: number, part: Part) => `${part}:${id}`

function emitProxy(id: number, part: Part, s: ProxyStatusDTO): void {
  core.emit('media.proxy.progress', { id, part, state: s.state, progress: s.progress, error: s.error })
}

function hookProgress(): void {
  if (progressHooked) return
  progressHooked = true
  core.media.on<{ key: string; progress: number }>('media.transcode.progress', ({ key, progress }) => {
    const job = proxyJobs.get(key)
    if (!job) return
    job.progress = progress
    const [part, id] = key.split(':')
    emitProxy(Number(id), part as Part, { state: 'transcoding', progress, error: null }) // keys are built by jobKey()
  })
}

/** Resolves the video behind ck://media (primary video file) or ck://live (Live Photo motion sidecar). */
async function videoSource(id: number, part: Part): Promise<VideoSource> {
  const l = locateOnline(id)
  if (part === 'media') {
    if (l.mt !== 'video') throw new RpcError('VALIDATION', 'not a video')
    const row = core.sql.get<{ playable: Playable | null }>('SELECT playable FROM photos WHERE id = ?', id)
    if (!row) throw new RpcError('NOT_FOUND', `photo ${id} not found`)
    let playable = row.playable
    if (!playable) {
      // Not rendered with the helper yet: probe now and remember.
      const v = await core.media.call<HelperVideo | null>('probeVideo', { path: l.path })
      playable = v ? v.playable : l.ext === 'webm' ? 'native' : 'unsupported'
      core.sql.q('UPDATE photos SET playable = ?, video_codec = coalesce(?, video_codec) WHERE id = ?').run(playable, v?.codec ?? null, id)
    }
    return { path: l.path, ext: l.ext, playable, name: `m${id}-${contentTag(l)}.mp4` }
  }
  const m = core.sql.get<MotionFileRow>(
    `SELECT d.rel_path, f.name, f.ext, f.size, f.mtime_ms FROM files f JOIN folders d ON d.id = f.folder_id
     WHERE f.photo_id = ? AND f.role = 'sidecar_other' AND f.status = 'present' ORDER BY f.id LIMIT 1`,
    id
  )
  if (!m) throw new RpcError('NOT_FOUND', 'no Live Photo motion file')
  const rootPath = core.sql.val<string>('SELECT current_path FROM roots WHERE id = ?', l.rootId)
  if (rootPath === undefined) throw new RpcError('NOT_FOUND', `root ${l.rootId} not found`)
  const path = absPath(rootPath, m.rel_path, m.name)
  const tag = `${m.size.toString(36)}-${Math.floor(m.mtime_ms).toString(36)}`
  let playable = motionPlayable.get(`${path}:${tag}`)
  if (!playable) {
    const v = await core.media.call<HelperVideo | null>('probeVideo', { path })
    playable = v ? v.playable : 'unsupported'
    motionPlayable.set(`${path}:${tag}`, playable)
  }
  return { path, ext: m.ext, playable, name: `l${id}-${tag}.mp4` }
}

function startProxy(id: number, part: Part, src: VideoSource): ProxyJob {
  const key = jobKey(id, part)
  const existing = proxyJobs.get(key)
  if (existing) return existing
  hookProgress()
  proxyErrors.delete(key)
  const tmp = proxyCache.tmp(src.name)
  const job: ProxyJob = {
    progress: 0,
    promise: (async () => {
      try {
        await core.media.call<HelperTranscode>('transcode', { path: src.path, out: tmp, key })
        const path = await proxyCache.commit(tmp, src.name, src.name.slice(0, src.name.indexOf('-') + 1))
        emitProxy(id, part, { state: 'ready', progress: 1, error: null })
        return path
      } catch (err) {
        await rm(tmp, { force: true })
        const msg = err instanceof Error ? err.message : String(err)
        proxyErrors.set(key, msg)
        emitProxy(id, part, { state: 'failed', progress: null, error: msg })
        log.warn('proxy transcode failed', { id, part, err: msg })
        throw err
      } finally {
        proxyJobs.delete(key)
      }
    })()
  }
  // Failure is already logged, kept in proxyErrors and emitted; this only avoids an unhandled rejection when nobody awaits.
  job.promise.catch(() => undefined)
  proxyJobs.set(key, job)
  emitProxy(id, part, { state: 'transcoding', progress: 0, error: null })
  return job
}

/** `photo.proxyStatus`: state of the playable copy; `start` begins the transcode when one is needed. */
export async function proxyStatus(id: number, part: Part = 'media', start = false): Promise<ProxyStatusDTO> {
  const src = await videoSource(id, part)
  if (src.playable === 'native') return { state: 'native', progress: null, error: null }
  if (src.playable === 'unsupported') return { state: 'unsupported', progress: null, error: t('core.assets.videoUnsupported') }
  if (proxyCache.hit(src.name)) return { state: 'ready', progress: 1, error: null }
  const key = jobKey(id, part)
  const job = proxyJobs.get(key) ?? (start ? startProxy(id, part, src) : null)
  if (job) return { state: 'transcoding', progress: job.progress, error: null }
  const error = proxyErrors.get(key)
  return error ? { state: 'failed', progress: null, error } : { state: 'idle', progress: null, error: null }
}

const VIDEO_MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }

/** ck://media/<id> and ck://live/<id>: the original when Chromium plays it, else the cached / on-demand H.264 proxy. */
export async function playableAsset({ id, part }: { id: number; part: Part }): Promise<PlayableAsset> {
  const src = await videoSource(id, part)
  if (src.playable === 'native') return { path: src.path, mime: VIDEO_MIME[src.ext] ?? 'video/mp4' }
  if (src.playable === 'unsupported') return { pending: { state: 'unsupported', progress: null, error: 'unsupported video format' } }
  const hit = proxyCache.hit(src.name)
  if (hit) return { path: hit, mime: 'video/mp4' }
  const key = jobKey(id, part)
  // A failed proxy is retried only through photo.proxyStatus({start: true}); a request just reports the failure.
  const error = proxyErrors.get(key)
  if (error && !proxyJobs.has(key)) return { pending: { state: 'failed', progress: null, error } }
  const job = startProxy(id, part, src)
  return { pending: { state: 'transcoding', progress: job.progress, error: null } }
}
