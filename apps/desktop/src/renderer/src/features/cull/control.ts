import type { Flag } from '@shared/types'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { advanceIndex, idsWith } from './logic'
import { sessionOf, useCull } from './store'

/** Culling actions on the current photo of a session (keys, buttons, finishing screen). */

export interface CullCtx {
  /** Session key (see `sessionKey`). */
  key: string
  list: number[]
  index: number
}

export function moveTo(ctx: Pick<CullCtx, 'list'>, i: number): void {
  if (i < 0 || i >= ctx.list.length) return
  useApp.getState().select(ctx.list[i], i, 'single')
}

/** Next photo after `from` (only unreviewed when filtered, wrapping to earlier unreviewed ones); none → finishing screen. */
function advance(ctx: CullCtx, from = ctx.index): void {
  const next = advanceIndex(ctx.list, sessionOf(ctx.key).marks, from, useCull.getState().onlyUnreviewed)
  if (next < 0) return useCull.getState().setFinished(ctx.key)
  moveTo(ctx, next)
}

export async function flagCurrent(ctx: CullCtx, flag: Flag): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  const { dispatch, autoAdvance } = useCull.getState()
  dispatch(ctx.key, { type: 'flag', id, flag })
  if (autoAdvance) advance(ctx)
  try {
    await rpc('photo.setFlag', { sel: { include: [id] }, flag })
  } catch (e) {
    dispatch(ctx.key, { type: 'unmark', id })
    toastError(e, 'cull.flag')
  }
}

export function skipCurrent(ctx: CullCtx): void {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  useCull.getState().dispatch(ctx.key, { type: 'skip', id })
  advance(ctx)
}

export async function unflagCurrent(ctx: CullCtx): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id === undefined) return
  const wasFlag = sessionOf(ctx.key).marks[id] !== 'skip'
  useCull.getState().dispatch(ctx.key, { type: 'unmark', id })
  if (wasFlag) await rpc('photo.setFlag', { sel: { include: [id] }, flag: null }).catch((e: unknown) => toastError(e, 'cull.unflag'))
}

export async function rateCurrent(ctx: CullCtx, rating: number): Promise<void> {
  const id = ctx.list[ctx.index]
  if (id !== undefined) await rpc('photo.setRating', { sel: { include: [id] }, rating }).catch((e: unknown) => toastError(e, 'cull.rate'))
}

/** Rejected photos of the session plus RAW/JPEG partners that are not in the list themselves (same capture). */
export async function trashRejects(ctx: CullCtx): Promise<void> {
  const rejects = idsWith(ctx.list, sessionOf(ctx.key).marks, 'reject')
  if (!rejects.length) return useApp.getState().toast(t('cull.toast.noRejects'), 'info')
  const inList = new Set(ctx.list)
  // Partners are a convenience: without them the rejects themselves still go to the Trash (after the confirm).
  const partners = await rpc('stacks.partners', { ids: rejects, kinds: ['raw_jpeg'] }).catch(logged<number[]>('cull.partners', []))
  try {
    const r = await native('shell.trash', { ids: [...rejects, ...partners.filter((id) => !inList.has(id))] })
    if (r) useApp.getState().toast(t('cull.toast.trashed', { trashed: r.trashed, failed: r.failed }), r.failed ? 'error' : 'success')
  } catch (e) {
    toastError(e, 'cull.trash')
  }
}

export function showPicks(ctx: CullCtx): void {
  const picks = idsWith(ctx.list, sessionOf(ctx.key).marks, 'pick')
  useApp.getState().go({ view: 'browse', source: { kind: 'ids', ids: picks, label: t('cull.picks') }, label: t('cull.picks') })
}
