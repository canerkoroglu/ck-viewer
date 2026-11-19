import { scanPatternProblem, type GlobProblem } from '@shared/glob'

/** Pure helpers of Settings › Library › Scanning (ScanPatterns.tsx). */

/** Lists compared by value: every settings.set response republishes all settings with fresh arrays. */
export const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** Textarea → saved list: trimmed, non-empty, de-duplicated lines. */
export function patternLines(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    )
  ]
}

/** First line that can't be compiled (the settings schema would reject the whole list), 1-based. */
export function firstPatternProblem(text: string): { line: number; pattern: string; problem: GlobProblem } | null {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const problem = scanPatternProblem(lines[i])
    if (problem) return { line: i + 1, pattern: lines[i].trim(), problem }
  }
  return null
}
