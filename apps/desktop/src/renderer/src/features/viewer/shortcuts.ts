import type { MessageKey } from '@shared/i18n'
import type { viewer } from '@shared/i18n/en/viewer'

/** Default keyboard shortcuts (UI_UX §7). `Mod` renders as ⌘ on macOS and Ctrl elsewhere. Scopes/actions are message keys. */

export interface ShortcutGroup {
  scope: MessageKey
  items: { keys: string[]; action: MessageKey }[]
}

const S = 'viewer.shortcuts.scopes.'
const A = 'viewer.shortcuts.actions.'
type Scope = keyof typeof viewer.shortcuts.scopes
type Action = keyof typeof viewer.shortcuts.actions

const group = (scope: Scope, items: [string[], Action][]): ShortcutGroup => ({
  scope: `${S}${scope}` as MessageKey,
  items: items.map(([keys, action]) => ({ keys, action: `${A}${action}` as MessageKey }))
})

export const SHORTCUTS: ShortcutGroup[] = [
  group('global', [
    [['Mod+K'], 'focusSearch'],
    [['Mod+F'], 'toggleFilterBar'],
    [['Mod+,'], 'settings'],
    [['Mod+O'], 'addFolder'],
    [['Mod+1', 'Mod+2', 'Mod+3', 'Mod+4'], 'views'],
    [['Mod+Alt+1', 'Mod+Alt+2'], 'toggleSidebars'],
    [['Mod+[', 'Mod+]'], 'backForward'],
    [['Mod+Z', 'Mod+Shift+Z'], 'undoRedo'],
    [['Mod+J'], 'jobCenter'],
    [['Mod+Shift+P'], 'commandPalette'],
    [['Mod+G', 'Mod+Shift+O'], 'goTo'],
    [['Tab', 'Mod+Alt+←', 'Mod+Alt+→'], 'moveFocusPanels'],
    [['?'], 'cheatSheet']
  ]),
  group('sidebar', [
    [['↑', '↓', 'Home', 'End'], 'sidebarMove'],
    [['→', '←'], 'sidebarExpand'],
    [['Enter', 'Space'], 'openItem'],
    [['A–Z'], 'typeAhead']
  ]),
  group('gridList', [
    [['Arrows', 'Home', 'End', 'PgUp', 'PgDn'], 'moveFocus'],
    [['Shift+Arrows'], 'extendSelection'],
    [['Mod+A', 'Mod+D'], 'selectAllNone'],
    [['Drag', 'Shift+Drag', 'Mod+Drag'], 'marquee'],
    [['Enter'], 'openViewer'],
    [['Space'], 'quickLook'],
    [['Mod+=', 'Mod+-'], 'thumbSize'],
    [['Shift+J'], 'tileStyle'],
    [['Mod+Alt+P'], 'previewPane'],
    [['Alt+↓', 'Alt+↑'], 'nextPrevFolder'],
    [['Alt+←'], 'enclosingFolder'],
    [['Mod+Backspace', 'Delete'], 'trash'],
    [['H'], 'hide'],
    [['Mod+R'], 'reveal']
  ]),
  group('rating', [
    [['0', '–', '5'], 'setStars'],
    [['6', '7', '8', '9'], 'colorLabels'],
    [['Shift+6'], 'purpleLabel'],
    [['P', 'X', 'U'], 'flags'],
    [['.'], 'favorite'],
    [['Caps Lock'], 'autoAdvance']
  ]),
  group('viewer', [
    [['←', '→'], 'prevNextSelection'],
    [['Mod+Shift+A'], 'stepAll'],
    [['Z'], 'toggleFit'],
    [['Mod+0', 'Mod+=', 'Mod+-'], 'zoom'],
    [['F'], 'filmstrip'],
    [['Tab'], 'infoOverlay'],
    [['Shift+F'], 'faceBoxes'],
    [['L', 'Shift+L'], 'loupe'],
    [['B', 'Shift+B'], 'background'],
    [['R', 'Shift+R'], 'rotate'],
    [['M'], 'miniMap'],
    [['Mod+Shift+S'], 'slideshow'],
    [['Mod+Ctrl+F'], 'fullScreen'],
    [['Esc'], 'exitViewer']
  ]),
  group('quickLook', [
    [['←', '→'], 'prevNextSelection'],
    [['Enter'], 'openInViewer'],
    [['Space', 'Esc'], 'close']
  ]),
  group('video', [
    [['J', 'K', 'L'], 'shuttle'],
    [[',', '.'], 'frame']
  ]),
  group('slideshow', [
    [['Space'], 'pausePlay'],
    [['←', '→'], 'prevNext'],
    [['C'], 'captions'],
    [['Esc'], 'exit']
  ]),
  group('compare', [
    [['←', '→'], 'focusPane'],
    [['Mod+L'], 'linkZoom'],
    [['Z', 'Mod+0'], 'toggle100'],
    [['0–5', 'P', 'X'], 'rateFocused']
  ]),
  group('tagging', [
    [['T'], 'focusTag'],
    [['Alt+1', '–', 'Alt+9'], 'quickTag'],
    [['Mod+Shift+T'], 'tagManager']
  ]),
  group('peopleReview', [[['Y', 'N', 'S', 'Shift+Y'], 'peopleReview']]),
  group('map', [[['Shift+M'], 'mapSplit']])
]

/** Render a key combo for the platform (`Mod+Shift+S` → `⌘⇧S` on macOS, `Ctrl+Shift+S` elsewhere). */
export function keyLabel(combo: string, mac: boolean): string {
  if (combo === '–' || combo.length === 1) return combo
  const parts = combo.split('+')
  // A trailing empty part means the key itself is '+'/'='-like; keep the original text.
  if (parts.some((p) => !p)) return combo
  if (!mac) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+')
  const sym: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Backspace: '⌫', Enter: '↩', Esc: 'Esc' }
  return parts.map((p) => sym[p] ?? p).join('')
}
