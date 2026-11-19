import { useState } from 'react'
import { ImagePlus, Sparkles } from 'lucide-react'
import type { RewriteResultDTO } from '@shared/contract/llm'
import { t } from '@shared/i18n'
import { routeSearch } from '@shared/search-route'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { selectionCount, selectionDto, useApp } from '../../stores/app'
import { Button, Input, Sheet } from '../../components/ui'
import { Field, ToggleRow } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { openRoutedSearch } from '../search/actions'
import { usable, useProviders } from './providers'
import { ProviderPicker } from './payload'
import { NoProvider } from './RunSheet'

/**
 * "Rewrite search with AI" (SRCH-06): the model gets the query text and tag/place (opt-in person) names — photos only
 * when the user attaches them here. The answer splits into structured filters and free text; free text runs as a
 * semantic search when that is available, otherwise as keywords.
 */

const MAX_ATTACH = 4

function RewriteSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const list = usable(all, defaultId, false)
  const [picked, setPicked] = useState<number | null>(list[0]?.id ?? null)
  const providerId = picked ?? list[0]?.id ?? null
  const provider = list.find((p) => p.id === providerId)
  const [people, setPeople] = useState(false)
  // Snapshot of the selection when the sheet opened: attaching is an explicit opt-in per rewrite.
  const [sel] = useState(() => selectionDto())
  const [selCount] = useState(() => selectionCount(useApp.getState()))
  const [attach, setAttach] = useState(false)
  const canAttach = !!sel && selCount > 0 && !!provider?.params.vision
  const attaching = attach && canAttach
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RewriteResultDTO | null>(null)

  const rewrite = async () => {
    if (providerId === null) return
    setBusy(true)
    try {
      setResult(await rpc('llm.rewriteSearch', { providerId, text, includePeople: people, photos: attaching && sel ? sel : undefined }))
    } catch (e) {
      toastError(e, 'llm.rewriteSearch')
    } finally {
      setBusy(false)
    }
  }
  const route = result ? routeSearch(result.filters, result.text, result.semanticAvailable) : null
  const apply = () => {
    if (!route || (!route.search && !route.semantic)) return
    openRoutedSearch(route)
    onClose()
  }

  return (
    <Sheet
      title={t('llm.rewrite.title')}
      onClose={() => !busy && onClose()}
      width={560}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {result ? (
            <Button variant="primary" disabled={!route?.search && !route?.semantic} onClick={apply}>
              {t('llm.rewrite.search')}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || providerId === null} onClick={() => void rewrite()}>
              <Sparkles size={13} /> {t(busy ? 'llm.rewrite.rewriting' : 'llm.rewrite.rewrite')}
            </Button>
          )}
        </>
      }
    >
      {list.length === 0 ? (
        <NoProvider vision={false} />
      ) : (
        <>
          <p className="mb-3 text-[13px]">“{text}”</p>
          <ProviderPicker list={list} value={providerId} onChange={setPicked} />
          <p className="mb-2 text-xs text-muted">{t('llm.rewrite.sent', { attached: attaching ? 'yes' : 'no', count: Math.min(selCount, MAX_ATTACH) })}</p>
          <ToggleRow
            label={t('llm.rewrite.people')}
            hint={t(provider?.locality === 'cloud' ? 'llm.rewrite.peopleCloud' : 'llm.rewrite.peopleLocal')}
            checked={people}
            onChange={setPeople}
          />
          {sel && selCount > 0 && (
            <ToggleRow
              label={t('llm.rewrite.attach', { capped: selCount > MAX_ATTACH ? 'yes' : 'no', max: MAX_ATTACH, count: selCount })}
              hint={
                provider?.params.vision ? t('llm.rewrite.attachHint') : t('llm.rewrite.noVision', { name: provider?.name ?? t('llm.rewrite.thisProvider') })
              }
              checked={attaching}
              onChange={(v) => canAttach && setAttach(v)}
            />
          )}
          {result && route && (
            <div className="mt-3 rounded-md border border-dashed border-accent/60 p-2">
              <div className="mb-2 flex items-center gap-1 text-[11px] text-muted">
                <Sparkles size={11} className="text-accent" /> {t('llm.rewrite.suggested', { provider: provider?.name ?? '' })}
                {attaching && <ImagePlus size={11} className="ml-1" aria-label={t('llm.rewrite.usedPhotos')} />}
              </div>
              <Field label={t('llm.rewrite.filters')}>
                <Input
                  className="w-full font-mono"
                  value={result.filters}
                  onChange={(e) => setResult({ ...result, filters: e.target.value })}
                  spellCheck={false}
                  placeholder={t('llm.rewrite.none')}
                />
              </Field>
              <Field label={t(route.semantic ? 'llm.rewrite.semantic' : 'llm.rewrite.keywords')}>
                <Input
                  className="w-full"
                  value={result.text}
                  onChange={(e) => setResult({ ...result, text: e.target.value })}
                  placeholder={t('llm.rewrite.none')}
                />
              </Field>
              {!result.semanticAvailable && result.text.trim() && <p className="text-[11px] text-faint">{t('llm.rewrite.enableSemantic')}</p>}
              {result.explanation && <p className="mt-1 text-[11px] text-faint">{result.explanation}</p>}
            </div>
          )}
        </>
      )}
    </Sheet>
  )
}

export function openRewriteSheet(text: string): void {
  openSheet((close) => <RewriteSheet text={text} onClose={close} />)
}
