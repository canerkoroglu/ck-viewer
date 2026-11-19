import { useState } from 'react'
import { SETTINGS_SCHEMA } from '@shared/contract/settings'
import type { GlobProblem } from '@shared/glob'
import { Button } from '../../components/ui'
import { Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'
import { t } from '@shared/i18n'
import { code, rich } from '../../lib/rich'
import { firstPatternProblem, patternLines, sameList } from './scan-patterns'

/** Settings › Library › Scanning: include/exclude glob patterns for the scanner and watchers (LIB-02). */

const DEFAULT_EXCLUDE = SETTINGS_SCHEMA['library.exclude'].parse(undefined)

const PROBLEM_KEY = {
  range: 'settings.scan.invalidRange',
  brace: 'settings.scan.invalidBrace',
  tooMany: 'settings.scan.invalidTooMany'
} as const satisfies Record<GlobProblem, string>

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
  const [error, setError] = useState<string | null>(null)
  // Follow saved changes (load, reset to defaults); edits are saved on blur. Compared by value (sameList), so another
  // field's save, which republishes every setting, doesn't wipe text typed here meanwhile.
  const [shown, setShown] = useState(value)
  if (!sameList(value ?? [], shown ?? [])) {
    setShown(value)
    setText(value?.join('\n') ?? '')
    setError(null)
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
        onChange={(e) => {
          setText(e.target.value)
          setError(null)
        }}
        onBlur={() => {
          const problem = firstPatternProblem(text)
          setError(problem && t(PROBLEM_KEY[problem.problem], { line: problem.line, pattern: problem.pattern }))
          if (problem) return
          const list = patternLines(text)
          if (value && !sameList(list, value)) onSave(list)
        }}
        aria-invalid={!!error}
        className="mt-2 w-full resize-y rounded-md border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg placeholder:text-faint outline-none focus:border-accent"
      />
      {error && (
        <div role="alert" className="mt-1 text-[12px] text-warn">
          {error}
        </div>
      )}
    </div>
  )
}

export function ScanPatterns() {
  const s = useSettings()
  const exclude = s?.['library.exclude']
  return (
    <Group title={t('settings.scan.title')}>
      <Field label={t('settings.scan.patterns')} description={<>{rich('settings.scan.patternsDesc', { code })}</>} />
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
