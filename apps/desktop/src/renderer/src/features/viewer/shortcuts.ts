/** Default keyboard shortcuts (UI_UX §7). `Mod` renders as ⌘ on macOS and Ctrl elsewhere. */

export interface ShortcutGroup {
  scope: string
  items: { keys: string[]; action: string }[]
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    scope: 'Global',
    items: [
      { keys: ['Mod+K'], action: 'Focus search' },
      { keys: ['Mod+F'], action: 'Toggle filter bar' },
      { keys: ['Mod+,'], action: 'Settings' },
      { keys: ['Mod+O'], action: 'Add folder' },
      { keys: ['Mod+1', 'Mod+2', 'Mod+3', 'Mod+4'], action: 'Grid / List / Timeline / Map' },
      { keys: ['Mod+Alt+1', 'Mod+Alt+2'], action: 'Toggle left / right sidebar' },
      { keys: ['Mod+[', 'Mod+]'], action: 'Back / Forward' },
      { keys: ['Mod+Z', 'Mod+Shift+Z'], action: 'Undo / Redo' },
      { keys: ['Mod+J'], action: 'Job center' },
      { keys: ['Mod+Shift+P'], action: 'Command palette' },
      { keys: ['Mod+G', 'Mod+Shift+O'], action: 'Go to folder, album, person, place, year or path' },
      { keys: ['Tab', 'Mod+Alt+←', 'Mod+Alt+→'], action: 'Move focus: sidebar ↔ grid ↔ inspector' },
      { keys: ['?'], action: 'Shortcut cheat sheet' }
    ]
  },
  {
    scope: 'Sidebar',
    items: [
      { keys: ['↑', '↓', 'Home', 'End'], action: 'Move between items (the grid follows folders)' },
      { keys: ['→', '←'], action: 'Expand / collapse, child / parent' },
      { keys: ['Enter', 'Space'], action: 'Open item' },
      { keys: ['A–Z'], action: 'Jump by name (type-ahead)' }
    ]
  },
  {
    scope: 'Grid / List',
    items: [
      { keys: ['Arrows', 'Home', 'End', 'PgUp', 'PgDn'], action: 'Move focus' },
      { keys: ['Shift+Arrows'], action: 'Extend selection' },
      { keys: ['Mod+A', 'Mod+D'], action: 'Select all / none' },
      { keys: ['Drag', 'Shift+Drag', 'Mod+Drag'], action: 'Marquee from empty space: select / add to / toggle selection' },
      { keys: ['Enter'], action: 'Open viewer' },
      { keys: ['Space'], action: 'Quick Look' },
      { keys: ['Mod+=', 'Mod+-'], action: 'Thumbnail size' },
      { keys: ['Shift+J'], action: 'Cycle tile style (square / fit / justified / masonry)' },
      { keys: ['Mod+Alt+P'], action: 'Cycle preview pane (right / bottom / filmstrip / off)' },
      { keys: ['Alt+↓', 'Alt+↑'], action: 'Next / previous folder' },
      { keys: ['Alt+←'], action: 'Enclosing folder' },
      { keys: ['Mod+Backspace', 'Delete'], action: 'Move to trash' },
      { keys: ['H'], action: 'Hide / unhide' },
      { keys: ['Mod+R'], action: 'Reveal in Finder' }
    ]
  },
  {
    scope: 'Rating (grid + viewer)',
    items: [
      { keys: ['0', '–', '5'], action: 'Set stars' },
      { keys: ['6', '7', '8', '9'], action: 'Red / Yellow / Green / Blue label' },
      { keys: ['Shift+6'], action: 'Purple label' },
      { keys: ['P', 'X', 'U'], action: 'Pick / Reject / Unflag' },
      { keys: ['.'], action: 'Toggle favorite' },
      { keys: ['Caps Lock'], action: 'Auto-advance after rating (viewer)' }
    ]
  },
  {
    scope: 'Viewer',
    items: [
      { keys: ['←', '→'], action: 'Previous / next (within the selection when 2+ are selected)' },
      { keys: ['Mod+Shift+A'], action: 'Step through selection / all photos' },
      { keys: ['Z'], action: 'Toggle fit / 100%' },
      { keys: ['Mod+0', 'Mod+=', 'Mod+-'], action: 'Fit / zoom in / zoom out' },
      { keys: ['F'], action: 'Toggle filmstrip' },
      { keys: ['Tab'], action: 'Cycle info overlay (none → basic → EXIF)' },
      { keys: ['Shift+F'], action: 'Toggle face boxes' },
      { keys: ['L', 'Shift+L'], action: 'Loupe while held / toggle (wheel: 100–400 %)' },
      { keys: ['B', 'Shift+B'], action: 'Cycle background (black / grey / light / checkerboard)' },
      { keys: ['R', 'Shift+R'], action: 'Rotate view CW / CCW' },
      { keys: ['M'], action: 'Toggle mini-map (photos with a location; click it to open the map)' },
      { keys: ['Mod+Shift+S'], action: 'Slideshow' },
      { keys: ['Mod+Ctrl+F'], action: 'Full screen' },
      { keys: ['Esc'], action: 'Exit viewer' }
    ]
  },
  {
    scope: 'Quick Look',
    items: [
      { keys: ['←', '→'], action: 'Previous / next (within the selection when 2+ are selected)' },
      { keys: ['Enter'], action: 'Open in viewer' },
      { keys: ['Space', 'Esc'], action: 'Close' }
    ]
  },
  {
    scope: 'Video',
    items: [
      { keys: ['J', 'K', 'L'], action: 'Shuttle back / pause / forward (repeat to speed up)' },
      { keys: [',', '.'], action: 'Previous / next frame' }
    ]
  },
  {
    scope: 'Slideshow',
    items: [
      { keys: ['Space'], action: 'Pause / play' },
      { keys: ['←', '→'], action: 'Previous / next' },
      { keys: ['C'], action: 'Toggle captions' },
      { keys: ['Esc'], action: 'Exit' }
    ]
  },
  {
    scope: 'Compare',
    items: [
      { keys: ['←', '→'], action: 'Focus previous / next pane' },
      { keys: ['Mod+L'], action: 'Link / unlink zoom and pan' },
      { keys: ['Z', 'Mod+0'], action: 'Toggle 100% / fit' },
      { keys: ['0–5', 'P', 'X'], action: 'Rate / flag the focused pane' }
    ]
  },
  {
    scope: 'Tagging',
    items: [
      { keys: ['T'], action: 'Focus tag input in inspector' },
      { keys: ['Alt+1', '–', 'Alt+9'], action: 'Apply tag from quick slot' },
      { keys: ['Mod+Shift+T'], action: 'Tag manager' }
    ]
  },
  {
    scope: 'People review',
    items: [{ keys: ['Y', 'N', 'S', 'Shift+Y'], action: 'Accept / reject / skip / accept all ≥ threshold' }]
  },
  { scope: 'Map', items: [{ keys: ['Shift+M'], action: 'Toggle map / grid split' }] }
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
