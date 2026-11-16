import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { native } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { reportError } from '../../lib/report'
import { Button, IconButton, Toggle } from '../../components/ui'
import { Field, Group } from './parts'
import { parseEgressRows, summarizeEgress, type Egress } from './privacy'
import { setSetting, useSettings } from './useSettings'
import { CrashReportsGroup } from './CrashReports'

/** Settings › Privacy: offline mode, what stays local, and the network activity log. */
export function PrivacyPanel() {
  const s = useSettings()
  const [log, setLog] = useState<Egress[] | null>(null)
  const [showAll, setShowAll] = useState(false)
  const load = useCallback(
    () =>
      void native('app.egressLog', { limit: 2000 })
        .then((rows) => setLog(parseEgressRows(rows)))
        .catch((e: unknown) => {
          reportError('app.egressLog', e)
          setLog([])
        }),
    []
  )
  useEffect(load, [load])

  const summary = useMemo(() => summarizeEgress(log ?? []), [log])

  return (
    <>
      <Group title="Network">
        <Field
          label="Offline mode"
          description="Block every network request: maps come only from the local cache, downloaded offline areas and the built-in world map; model downloads, map area downloads and online services are disabled. Browsing, search, faces and duplicates keep working."
        >
          <Toggle label="Offline mode" checked={s?.['privacy.offline'] ?? false} disabled={!s} onChange={(v) => void setSetting('privacy.offline', v)} />
        </Field>
      </Group>
      <CrashReportsGroup />
      <Group title="What never leaves this Mac">
        <div className="flex gap-3 px-4 py-3 text-[12px] leading-[1.55] text-muted">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-ok" />
          <ul className="list-disc space-y-0.5 pl-4">
            <li>Your photos, videos, thumbnails and previews.</li>
            <li>Face crops, face embeddings and people names (embeddings can be encrypted at rest with a key in the macOS Keychain).</li>
            <li>Image embeddings for semantic search, ratings, tags, albums and all catalog data.</li>
            <li>File names, folder paths and GPS coordinates — place names are resolved with the bundled offline GeoNames database.</li>
          </ul>
        </div>
        <div className="px-4 py-3 text-[12px] leading-[1.55] text-muted">
          The only network traffic is map tiles you look at (OpenFreeMap, OpenStreetMap, terrain and imagery tiles, cached for 30 days), map areas you download
          for offline use, model files you choose to download, place searches you send online (only if you turn on online place search in Maps &amp; Places —
          just the search text goes to Photon or Nominatim), and AI providers you configure yourself. Each request is listed below. There is no telemetry,
          analytics or account.
        </div>
      </Group>
      <Group
        title="Network activity log"
        right={
          <IconButton label="Refresh log" onClick={load}>
            <RefreshCw size={13} />
          </IconButton>
        }
      >
        {log && !log.length && <Field label="No network requests recorded" description="Nothing has been sent from this Mac." />}
        {summary.length > 0 && (
          <table className="w-full text-[12px]">
            <thead className="text-left text-[11px] text-muted">
              <tr className="border-b border-line">
                <th className="px-4 py-1.5 font-medium">Host</th>
                <th className="px-2 py-1.5 font-medium">Purpose</th>
                <th className="px-2 py-1.5 text-right font-medium">Requests</th>
                <th className="px-2 py-1.5 text-right font-medium">Received</th>
                <th className="px-4 py-1.5 text-right font-medium">Last</th>
              </tr>
            </thead>
            <tbody className="tabular">
              {summary.map((r) => (
                <tr key={`${r.host}-${r.purpose}`} className="border-b border-line/50 last:border-0">
                  <td className="px-4 py-1.5">{r.host}</td>
                  <td className="px-2 py-1.5 text-muted">{r.purpose}</td>
                  <td className="px-2 py-1.5 text-right">{fmtCount(r.n)}</td>
                  <td className="px-2 py-1.5 text-right">{fmtBytes(r.bytes)}</td>
                  <td className="px-4 py-1.5 text-right text-muted">{new Date(r.last).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {log && log.length > 0 && (
          <div className="px-4 py-2">
            <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}>
              {showAll ? 'Hide individual requests' : `Show last ${Math.min(log.length, 300)} requests`}
            </Button>
            {showAll && (
              <div className="mt-1 max-h-72 overflow-auto font-mono text-[11px] text-muted">
                {log.slice(0, 300).map((r, i) => (
                  <div key={i} className="flex gap-3 py-px">
                    <span className="w-40 shrink-0">{new Date(r.t).toLocaleString()}</span>
                    <span className="w-10 shrink-0">{r.status}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {r.host} · {r.purpose}
                    </span>
                    <span className="w-16 shrink-0 text-right">{fmtBytes(r.bytes)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Group>
    </>
  )
}
