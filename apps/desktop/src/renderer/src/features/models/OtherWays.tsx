import { useState } from 'react'
import { Check, Copy, Download, FileUp, FolderOpen } from 'lucide-react'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, IconButton, Input } from '../../components/ui'
import { ExternalLink } from '../settings/parts'
import { checkMessage } from './missing'

/** Typed addresses by model: the panel is taken down while a download runs, and comes back when it fails. */
const typed = new Map<string, string>()

const copy = (text: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => useApp.getState().toast(t('settings.models.other.copied'), 'success'))
    .catch((e: unknown) => toastError(e, 'models.copy'))

/** Lets the user pick the model's file (or, with several files, the folder holding them) and installs it. */
export async function installFromFile(m: ModelStatusDTO, onPicked?: () => void): Promise<void> {
  // One file → pick the file itself; several → pick the folder holding them (any name / Hugging Face layout).
  const single = m.files.length === 1
  const tok = await native('dialog.openFile', {
    title: single ? t('settings.models.chooseFile', { file: m.files[0], name: m.name }) : t('settings.models.chooseFolder', { files: m.files.join(', ') }),
    directory: !single,
    filters: single ? [{ name: t('settings.models.modelFile'), extensions: [m.files[0].split('.').pop() ?? 'onnx'] }] : undefined
  })
  if (!tok) return
  onPicked?.()
  const r = await rpc('ai.models.installFromFile', { id: m.id, pathToken: tok.token })
  useApp
    .getState()
    .toast(
      r.missing.length
        ? t('settings.models.partial', { name: m.name, installed: r.installed.join(', '), missing: r.missing.join(', ') })
        : t('settings.models.installed', { name: m.name }),
      r.missing.length ? 'info' : 'success'
    )
}

/**
 * For a model whose usual source cannot be reached: download it from another address, or put its files into the
 * model's folder by hand. Shows what failed, the files with their original addresses, and the exact folder.
 */
export function OtherWays({ model: m, offline, onStarted }: { model: ModelStatusDTO; offline: boolean; onStarted?: () => void }) {
  const [url, setUrl] = useState(() => typed.get(m.id) ?? '')
  const [checking, setChecking] = useState(false)
  const single = m.files.length === 1

  const download = async () => {
    try {
      await rpc('ai.models.install', { id: m.id, url: url.trim() })
      onStarted?.()
    } catch (e) {
      toastError(e, 'models.other.install')
    }
  }
  const check = async () => {
    setChecking(true)
    try {
      const r = await rpc('ai.models.checkFolder', { id: m.id })
      useApp.getState().toast(checkMessage(m.name, r), r.installed ? 'success' : r.wrong.length ? 'error' : 'info')
    } catch (e) {
      toastError(e, 'models.other.check')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="mt-2 space-y-3 rounded-lg border border-line bg-bg/50 p-3 text-[12px]" data-other-ways={m.id}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim() && !offline) void download()
        }}
      >
        <div className="mb-1 font-medium text-fg">{t('settings.models.other.address')}</div>
        <div className="mb-1.5 text-muted">{t(single ? 'settings.models.other.addressFile' : 'settings.models.other.addressFolder')}</div>
        <div className="flex gap-2">
          <Input
            className="min-w-0 flex-1"
            type="url"
            value={url}
            onChange={(e) => {
              typed.set(m.id, e.target.value)
              setUrl(e.target.value)
            }}
            placeholder={single ? `https://…/${m.files[0]}` : 'https://…/'}
            aria-label={t('settings.models.other.addressLabel', { name: m.name })}
            spellCheck={false}
          />
          <Button type="submit" disabled={!url.trim() || offline} title={offline ? t('settings.models.offlineOn') : undefined}>
            <Download size={12} /> {t('settings.models.other.download')}
          </Button>
        </div>
      </form>
      <div>
        <div className="mb-1 font-medium text-fg">{t('settings.models.other.manual')}</div>
        <ol className="list-decimal space-y-1.5 pl-4 text-muted">
          <li>
            {t('settings.models.other.getFiles')}
            <ul className="mt-1 space-y-0.5">
              {m.sources.map((f) => (
                <li key={f.name} className="flex items-center gap-1.5">
                  <span className="flex w-3 shrink-0 text-ok">{f.present && <Check size={12} aria-label={t('settings.models.other.present')} />}</span>
                  <span className="min-w-0 truncate" title={f.url}>
                    <ExternalLink href={f.url}>{f.name}</ExternalLink>
                  </span>
                  <span className="shrink-0 text-faint tabular">{fmtBytes(f.bytes)}</span>
                  <IconButton label={t('settings.models.other.copyLink', { file: f.name })} onClick={() => copy(f.url)} className="h-5 w-5">
                    <Copy size={11} />
                  </IconButton>
                </li>
              ))}
            </ul>
          </li>
          <li>
            {t('settings.models.other.putInto')}
            <div className="mt-1 flex items-center gap-1.5">
              <code className="min-w-0 flex-1 break-all rounded bg-elev px-2 py-1 font-mono text-[11px] text-fg select-text" data-model-folder>
                {m.folder}
              </code>
              <IconButton label={t('settings.models.other.copyPath')} onClick={() => copy(m.folder)}>
                <Copy size={12} />
              </IconButton>
              <Button size="sm" onClick={() => void native('models.openFolder', { id: m.id }).catch((e: unknown) => toastError(e, 'models.openFolder'))}>
                <FolderOpen size={12} /> {t('settings.models.other.openFolder')}
              </Button>
            </div>
          </li>
          <li>
            <span className="flex items-center gap-2">
              <span className="flex-1">{t('settings.models.other.thenCheck')}</span>
              <Button size="sm" onClick={() => void check()} disabled={checking}>
                <Check size={12} /> {t(checking ? 'settings.models.verifying' : 'settings.models.other.check')}
              </Button>
            </span>
          </li>
        </ol>
        <button
          className="mt-2 inline-flex items-center gap-1 text-accent hover:underline"
          onClick={() => void installFromFile(m).catch((e: unknown) => toastError(e, 'ai.models.installFromFile'))}
        >
          <FileUp size={12} /> {t(single ? 'settings.models.other.pickFile' : 'settings.models.other.pickFolder')}
        </button>
      </div>
    </div>
  )
}
