import { Sparkles } from 'lucide-react'
import { errMessage, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Progress, Toggle } from '../../components/ui'
import { Badge, ExternalLink, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import { setStatus, useSemanticStatus } from './status'

/** Settings → Semantic search: enable (downloads SigLIP 2 on first use), index progress, default relevance. */
export function SemanticSettings() {
  const st = useSemanticStatus()
  const s = useSettings()
  if (!st || !s) return <Field label="Loading…" />
  const offline = s['privacy.offline']
  const toggle = async (on: boolean) => {
    try {
      setStatus(await rpc('search.setEnabled', { on }))
    } catch (e) {
      useApp.getState().toast(errMessage(e), 'error')
    }
  }
  const downloading = st.enabled && !st.installed
  return (
    <>
      <div className="mb-4 flex gap-2 text-[12px] leading-[1.5] text-muted">
        <Sparkles size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>
          Describe what you are looking for (“kids at the beach”, “red car at night”, “Hund im Schnee”) and Find Similar by content. Runs entirely on this Mac
          with <ExternalLink href={st.licenseUrl}>{st.modelName}</ExternalLink> ({st.license}); nothing is uploaded.
        </span>
      </div>
      <Group title="Semantic search">
        <Field
          label="Enable semantic search"
          description={
            st.installed ? (
              'Model installed.'
            ) : (
              <>
                Downloads the model once ({fmtBytes(st.modelBytes)}, {st.license}) through the network gateway, then indexes your photos in the background.
                {offline && <span className="text-warn"> Offline mode is on — turn it off in Privacy to download.</span>}
              </>
            )
          }
        >
          <div className="flex items-center gap-2">
            {st.installed ? <Badge tone="ok">Installed</Badge> : <Badge tone="muted">{fmtBytes(st.modelBytes)}</Badge>}
            <Toggle checked={st.enabled} onChange={(v) => void toggle(v)} label="Enable semantic search" />
          </div>
        </Field>
        {downloading && (
          <div className="px-4 pb-3">
            {st.installing ? (
              <div className="mb-1 text-[12px] text-muted">Downloading model… {Math.round((st.progress ?? 0) * 100)}%</div>
            ) : (
              <div className="mb-1 flex items-center gap-2 text-[12px] text-muted">
                The model is not downloaded yet.
                <Button size="sm" disabled={offline} onClick={() => void toggle(true)}>
                  Download now
                </Button>
              </div>
            )}
            <Progress value={st.progress ?? 0} />
          </div>
        )}
        {st.enabled && st.installed && (
          <div className="px-4 pb-3">
            <div className="mb-1 text-[12px] text-muted">
              {st.pending > 0 ? `Indexing: ${fmtCount(st.indexed)} of ${fmtCount(st.total)} photos` : `${fmtCount(st.indexed)} photos indexed`}
            </div>
            <Progress value={st.total ? st.indexed / st.total : 1} />
          </div>
        )}
        <Field
          label="Default relevance"
          description="Results below this image–text similarity are hidden. Adjust per search with the slider above the results."
        >
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={0.25}
              step={0.005}
              value={s['semantic.minScore']}
              onChange={(e) => void setSetting('semantic.minScore', Number(e.target.value))}
              aria-label="Default relevance"
              className="w-36"
            />
            <span className="w-9 text-right tabular-nums">{Math.round(s['semantic.minScore'] * 100)}%</span>
          </div>
        </Field>
      </Group>
    </>
  )
}
