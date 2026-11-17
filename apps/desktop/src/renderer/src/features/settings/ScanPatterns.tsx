import { useState, type ReactNode } from 'react'
import { SETTINGS_SCHEMA } from '@shared/contract/settings'
import { Button } from '../../components/ui'
import { Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'
import { t, tRich } from '@shared/i18n'

/** Settings › Library › Scanning: include/exclude glob patterns for the scanner and watchers (LIB-02). */

const DEFAULT_EXCLUDE = SETTINGS_SCHEMA['library.exclude'].parse(undefined)

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

function PatternList({
  label,
  description,
  value,
  placeholder,
  onSave,
  onReset
}: {
  label: string
  description: string
  value: string[] | undefined
  placeholder: string
  onSave: (list: string[]) => void
  onReset?: () => void
}) {
  const [text, setText] = useState(value?.join('\n') ?? '')
  // Follow saved changes (load, reset to defaults); edits are saved on blur.
  const [shown, setShown] = useState(value)
  if (value !== shown) {
    setShown(value)
    setText(value?.join('\n') ?? '')
  }
  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-6">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] text-fg">{label}</div>
          <div className="mt-0.5 text-[12px] leading-[1.45] text-muted">{description}</div>
        </div>
        {onReset && (
          <Button size="sm" variant="ghost" onClick={onReset}>
            {t('settings.scan.resetDefaults')}
          </Button>
        )}
      </div>
      <textarea
        aria-label={label}
        value={text}
        disabled={!value}
        placeholder={placeholder}
        spellCheck={false}
        rows={Math.min(12, Math.max(3, text.split('\n').length + 1))}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const list = [
            ...new Set(
              text
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
            )
          ]
          if (value && !sameList(list, value)) onSave(list)
        }}
        className="mt-2 w-full resize-y rounded-md border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg placeholder:text-faint outline-none focus:border-accent"
      />
    </div>
  )
}

export function ScanPatterns() {
  const s = useSettings()
  const exclude = s?.['library.exclude']
  return (
    <Group title={t('settings.scan.title')}>
      <Field
        label={t('settings.scan.patterns')}
        description={<>{tRich<ReactNode>('settings.scan.patternsDesc', { code: (c) => <code key={String(c)}>{c}</code> })}</>}
      />
      <PatternList
        label={t('settings.scan.exclude')}
        description={t('settings.scan.excludeDesc')}
        value={exclude}
        placeholder={t('settings.scan.excludePlaceholder')}
        onSave={(list) => void setSetting('library.exclude', list)}
        onReset={exclude && !sameList(exclude, DEFAULT_EXCLUDE) ? () => void setSetting('library.exclude', DEFAULT_EXCLUDE) : undefined}
      />
      <PatternList
        label={t('settings.scan.include')}
        description={t('settings.scan.includeDesc')}
        value={s?.['library.include']}
        placeholder={t('settings.scan.includePlaceholder')}
        onSave={(list) => void setSetting('library.include', list)}
      />
    </Group>
  )
}
