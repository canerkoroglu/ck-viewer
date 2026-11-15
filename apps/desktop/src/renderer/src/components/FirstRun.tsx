import { useEffect, useState } from 'react'
import { FolderPlus, ScanFace, ShieldCheck } from 'lucide-react'
import type { RootDTO } from '@shared/types'
import { onEvent, rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { addFolder } from '../lib/actions'
import { Button, Toggle, cx } from './ui'

/** First-run flow (UI_UX §4.13): privacy statement, folders, write policy, face recognition opt-in. */
export function FirstRun() {
  const [show, setShow] = useState(false)
  const [step, setStep] = useState(0)
  const [roots, setRoots] = useState<RootDTO[]>([])
  const [policy, setPolicy] = useState<'sidecar' | 'catalog'>('sidecar')
  const [faces, setFaces] = useState(false)
  useEffect(() => {
    void rpc('core.status', {})
      .then((s) => setShow(s.firstRun))
      .catch(logged('firstRun.status'))
    const load = () => void rpc('library.listRoots', {}).then(setRoots).catch(logged('firstRun.roots'))
    load()
    return onEvent('library.changed', load)
  }, [])
  if (!show) return null
  const finish = async () => {
    try {
      await rpc('settings.set', { key: 'metadata.writePolicy', value: policy })
      await rpc('settings.set', { key: 'faces.enabled', value: faces })
      await rpc('settings.set', { key: 'app.firstRunDone', value: true })
      setShow(false)
    } catch (e) {
      toastError(e, 'firstRun.finish')
    }
  }
  const steps = [
    <div key="0">
      <ShieldCheck size={28} className="mb-3 text-accent" />
      <h1 className="mb-2 text-xl font-semibold">Welcome to CK Viewer</h1>
      <p className="leading-relaxed text-muted">
        A fast, private photo manager. Your photos stay where they are and are never uploaded. Thumbnails, metadata, faces and search indexes are stored only on
        this Mac. Nothing leaves your computer unless you explicitly send it somewhere.
      </p>
    </div>,
    <div key="1">
      <FolderPlus size={28} className="mb-3 text-accent" />
      <h1 className="mb-2 text-xl font-semibold">Add your photo folders</h1>
      <p className="mb-4 text-muted">Folders are cataloged in place. You can start browsing while scanning continues in the background.</p>
      <Button variant="primary" onClick={() => void addFolder()}>
        Choose a folder…
      </Button>
      <div className="mt-3 space-y-1">
        {roots.map((r) => (
          <div key={r.id} className="truncate text-[12px] text-muted">
            ✓ {r.path}
          </div>
        ))}
      </div>
    </div>,
    <div key="2">
      <h1 className="mb-2 text-xl font-semibold">Where should edits be saved?</h1>
      {(
        [
          [
            'sidecar',
            'Catalog + XMP sidecars (recommended)',
            'Ratings, labels and keywords are also written to .xmp files next to your photos, readable by Lightroom, darktable, digiKam and Bridge. Originals are never modified.'
          ],
          ['catalog', 'Catalog only', 'Edits stay inside CK Viewer. No files are written next to your photos.']
        ] as const
      ).map(([v, t, d]) => (
        <button
          key={v}
          onClick={() => setPolicy(v)}
          className={cx('mb-2 block w-full rounded-lg border p-3 text-left', policy === v ? 'border-accent bg-accent/10' : 'border-line')}
        >
          <div className="font-medium">{t}</div>
          <div className="mt-1 text-[12px] text-muted">{d}</div>
        </button>
      ))}
    </div>,
    <div key="3">
      <ScanFace size={28} className="mb-3 text-accent" />
      <h1 className="mb-2 text-xl font-semibold">Face recognition</h1>
      <p className="mb-4 leading-relaxed text-muted">
        Find people across your library. Faces are detected and recognized entirely on this Mac with open-source models; face data is encrypted with a key kept
        in your Keychain and is never transmitted. Results appear within minutes with the bundled fast model; a high-accuracy model (AuraFace, ≈ 260 MB,
        Apache-2.0) is then downloaded once and refines them in the background — you can turn that off in Settings › Faces. You can delete all face data at any
        time.
      </p>
      <label className="flex items-center gap-3">
        <Toggle checked={faces} onChange={setFaces} label="Enable face recognition" />
        <span>Enable face recognition</span>
      </label>
    </div>
  ]
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60"
      data-first-run
      role="dialog"
      aria-modal
      aria-label="Welcome to CK Viewer"
    >
      <div className="w-[520px] rounded-2xl border border-line bg-panel p-8 shadow-2xl">
        <div className="min-h-[220px]">{steps[step]}</div>
        <div className="mt-6 flex items-center">
          <div className="flex flex-1 gap-1.5">
            {steps.map((_, i) => (
              <span key={i} className={cx('h-1.5 w-1.5 rounded-full', i === step ? 'bg-accent' : 'bg-line')} />
            ))}
          </div>
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          {step < steps.length - 1 ? (
            <Button variant="primary" className="ml-2" onClick={() => setStep(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button variant="primary" className="ml-2" onClick={() => void finish()}>
              Start
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
