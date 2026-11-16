import { useState } from 'react'
import { SETTINGS_SCHEMA } from '@shared/contract/settings'
import { Button } from '../../components/ui'
import { Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'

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
            Reset to defaults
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
    <Group title="Scanning">
      <Field
        label="Include and exclude patterns"
        description={
          <>
            One glob per line. A pattern without “/” matches a folder or file name anywhere (<code>@eaDir</code>, <code>*.lrdata</code>, <code>.*</code>); one
            with “/” matches the path inside a library folder (<code>Archive/2009</code>, <code>**/Previews</code>). <code>*</code> stays within a name,{' '}
            <code>**</code> spans folders, <code>{'{a,b}'}</code> lists alternatives. Changes rescan every folder; photos in newly excluded folders move to
            Missing Files until you remove them from the catalog.
          </>
        }
      />
      <PatternList
        label="Exclude"
        description="Folders and files matching any of these are skipped, with everything inside them."
        value={exclude}
        placeholder="node_modules"
        onSave={(list) => void setSetting('library.exclude', list)}
        onReset={exclude && !sameList(exclude, DEFAULT_EXCLUDE) ? () => void setSetting('library.exclude', DEFAULT_EXCLUDE) : undefined}
      />
      <PatternList
        label="Include only"
        description="When set, only photos and videos matching one of these are catalogued (folders are still searched; .xmp sidecars follow their photo). Leave empty to include everything."
        value={s?.['library.include']}
        placeholder="*.{cr3,arw,nef,dng,jpg}"
        onSave={(list) => void setSetting('library.include', list)}
      />
    </Group>
  )
}
