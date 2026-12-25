# UI/UX Specification — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md) · [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md)

---

## 1. Design principles

1. **Content first.** Photos occupy ≥ 70% of the window at default layout. Chrome is neutral grey; color is reserved for labels, selection, and state.
2. **Desktop, not dashboard.** No cards-with-shadows grids, no hero headers, no page-level scrolling. Dense, aligned panels with 1 px dividers, 13 px base UI text (macOS) / 12 pt Segoe-equivalent (Windows), native window controls, native menus, native context menus.
3. **Keyboard parity.** Every action reachable by keyboard; every frequent action has a single-key or single-chord shortcut.
4. **Never block.** Long operations show inline progress in the status bar and job center; the UI never shows a modal spinner for background work.
5. **Explain AI.** AI-originated data is visually distinct (dashed outline, sparkle glyph `Sparkles` from Lucide), always shows confidence and source (Local / Cloud).
6. **Reversible by default.** Destructive or file-touching actions show a confirmation naming exactly what changes; everything catalog-only is undoable.

## 2. Window layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ● ● ●  [◀ ▶]  Library › 2025 › Italy        [ Search… ⌘K ]  ⚲Filter ⇅Sort  ▦ ☰ ⧗ ⌖  ✦AI  ⚙ │  Toolbar (40 px)
├────────────┬─────────────────────────────────────────────────────┬───────────┤
│ LIBRARY    │  Filter bar (collapsible): ★≥3 ● Red  📷 X-T5  ✕     │ INSPECTOR │
│  All Photos│ ┌────┐┌────┐┌────┐┌────┐┌────┐┌────┐┌────┐┌────┐     │ ┌───────┐ │
│  Recent    │ │    ││    ││    ││    ││    ││    ││    ││    │     │ │preview│ │
│  Favorites │ └────┘└────┘└────┘└────┘└────┘└────┘└────┘└────┘     │ └───────┘ │
│ FOLDERS    │ ┌────┐┌────┐┌────┐ ...  virtualized thumbnail grid   │ ★★★★☆  ●  │
│  ▸ Pictures│ │    ││    ││    │                                   │ ♥  ⚑ Pick │
│  ▸ NAS ⚠   │ └────┘└────┘└────┘                                   │ Tags      │
│ PEOPLE (42)│                                                      │ People    │
│ PLACES     │                                                      │ Location  │
│ ALBUMS     │                                                      │ EXIF      │
│ SMART      │                                                      │ AI        │
│ TAGS       │                                                      │ File      │
├────────────┴─────────────────────────────────────────────────────┴───────────┤
│ 12,481 items · 3 selected · ⟳ Indexing faces 8,210/31,004 (12/s, ~38 min) ⏸ │  Status bar (24 px)
└──────────────────────────────────────────────────────────────────────────────┘
```

- Left sidebar: 220 px default, resizable 180–360 px, collapsible (`Cmd/Ctrl+Alt+1`).
- Right inspector: 300 px default, resizable 260–480 px, collapsible (`Cmd/Ctrl+Alt+2` / `I`).
- Both sidebars auto-hide in viewer mode; restore on exit.
- macOS: hidden-inset title bar with traffic lights integrated in toolbar; Windows/Linux: custom title bar with native-styled caption buttons (Window Controls Overlay on Windows).
- Minimum window: 960 × 600.

## 3. Navigation structure

```mermaid
flowchart LR
  Lib[Library] --> All[All Photos]
  Lib --> Recent[Recently Imported / Viewed]
  Lib --> Fav[Favorites]
  Lib --> Hidden[Hidden]
  Folders --> Root[Library roots] --> Sub[Subfolders]
  Timeline --> Year --> Month --> Day
  People --> Named[Named people] --> PersonPage
  People --> Unknown[Unknown clusters]
  People --> Review[Review suggestions]
  Places --> Map
  Places --> Country --> Region --> City
  Collections --> Albums --> AlbumFolders
  Collections --> Smart[Smart albums]
  Collections --> Builtin[Unrated / Rejected / Duplicates / Missing]
  Tags --> TagTree[Hierarchical tags]
```

Every sidebar node is a **source**: selecting it sets the grid's base query; the filter bar and search refine it. Breadcrumb in toolbar shows source › refinements. Back/forward (`Cmd+[`/`Cmd+]`, mouse buttons 4/5) traverse source history.

## 4. Main screens

### 4.1 Grid view (default)
- Tiles: square crop (default) or aspect-preserving justified rows (toggle `Shift+J`).
- Sizes: 96 / 160 / 240 / 360 px (`Cmd/Ctrl +/-`, slider in status bar).
- Tile overlays (show on hover or always, setting): stars, color label stripe, pick/reject flag, favorite, file-type badge (RAW, HEIC, VIDEO duration), stack count, offline badge, sidecar-conflict badge.
- Group headers when sorted by date or folder (sticky).
- Placeholder: dominant-color block (stored at index time) → low-res → final thumbnail; no layout shift.
- Selection: accent-colored 2 px border + check; focus ring distinct from selection.

### 4.2 List view
Columns (configurable, reorderable, resizable): thumbnail (32 px), name, date taken, rating, label, flag, dimensions, size, type, camera, lens, ISO, aperture, shutter, focal, folder, people, tags. Sortable; virtualized rows (28 px).

### 4.3 Timeline view
Vertical scroll of days grouped by month/year; right-edge scrubber with year/month ticks (like Photos/Google Photos); drag scrubber to jump. Density setting (day/month/year aggregation).

### 4.4 Viewer (full-window and full-screen)
- Enter: `Enter`, `Space` (quick look), double-click. Exit: `Esc`.
- Fit (default) / Fill / 1:1 (`Z` toggles fit↔100% at cursor) / zoom 5%–1600%, wheel zoom at cursor, drag to pan, pinch on trackpads.
- Progressive load: cached preview (2048 px) shows immediately; full-resolution decode swaps in when zoom > fit.
- Filmstrip (toggle `F`), info overlay (toggle `Tab` cycles: none → basic → EXIF), face boxes (toggle `Shift+F`), mini-map (in inspector).
- Prefetch ±2 neighbors.
- Rate/label/flag/tag shortcuts all work in viewer; optional "auto-advance after rating" (Lightroom caps-lock behavior; setting).
- Video: native `<video>` controls styled to match; J/K/L shuttle; frame step `,`/`.`.
- Slideshow (`Cmd/Ctrl+Shift+S`): interval, shuffle, loop, crossfade/none, show captions.

### 4.5 Compare (V1)
2–4 panes, synced zoom/pan (`Cmd/Ctrl+L` toggles link), rating keys apply to focused pane.

### 4.6 People
- **People home**: grid of circular face crops sorted by photo count; sections: Named, Unknown (clusters ≥ N faces), Hidden.
- **Person page**: header (cover face, name, photo count, birthdate), tabs: Photos | Faces | Suggestions. "Faces" tab shows every face crop for split/move operations.
- **Review suggestions** (critical workflow): one candidate person at a time, grid of suggested faces with confidence; keys `Y` accept, `N` reject (not this person), `S` skip, `Shift+Y` accept all ≥ threshold. Large face crop + context thumbnail on hover.
- **Unknown cluster**: "Who is this?" inline name field with autocomplete; Enter names entire cluster; deselect outliers first.
- Merge: drag one person onto another or select 2+ → "Merge". Confirm shows resulting counts.
- Split: in Faces tab, select faces → "Move to…" / "New person" / "Not this person".

### 4.7 Places / Map (V1)
- MapLibre map filling content area; clustered circles with count; at high zoom, thumbnail markers.
- Draw-rectangle / lasso selection filters the grid (split view: map top, grid bottom, toggle `Shift+M`).
- Tree: Country → Region → City with counts (left panel replaces folder tree while in Places).
- Assign location: drag photos from grid strip onto map; or inspector → "Set location…" (coordinate entry, offline place search over GeoNames, optional online search clearly labeled).
- Offline packs: Settings → Maps lists downloaded regions with size; status bar shows "Offline map — zoom limited" when beyond available zoom.

### 4.8 Search
- `Cmd/Ctrl+K` focuses toolbar search; typing shows a dropdown with: matching people, tags, places, albums, cameras (vocabulary chips), recent searches, and "Search photos semantically for '…'" (V1).
- Structured tokens render as chips (`★≥4`, `person:Alice`) and are editable.
- Semantic results show a relevance slider (minimum similarity) and "Why?" tooltip (matched by semantic / tag / text).
- Local-only indicator next to search field; if an LLM provider is used for query rewriting, the chip `✦ Cloud: Claude` appears and must be enabled per session.

### 4.9 Smart album editor
Modal sheet with nested rule groups:
```
Match [all ▾] of the following:
  [Rating ▾] [≥ ▾] [★★★★☆]                        ⊖
  [Date taken ▾] [in year ▾] [2025]                ⊖
  [Tag ▾] [contains ▾] [Vacation ▾ (incl. children ☑)] ⊖
  ⊕ Add rule   ⊕ Add group
Live preview: 1,284 photos            [Cancel] [Save]
```

### 4.10 Inspector panels (right sidebar)
Collapsible sections, order configurable, state persisted:
1. Preview + histogram (V1).
2. **Rating & labels**: stars, color label, flag, favorite.
3. **Tags**: chips with autocomplete input; AI suggestions row (dashed chips, confidence %, ✓/✕ each, "Accept all ≥ 80%").
4. **People**: list of faces in photo with name/“Unknown”/suggested name + confidence; click highlights box in viewer.
5. **Description**: title, caption (manual); AI description below, labeled with model/provider and "Use as caption" button.
6. **Location**: mini-map, place name, coordinates, "Edit".
7. **Camera & exposure**: make/model, lens, exposure triangle, focal length, flash.
8. **File**: path (click to reveal in Finder/Explorer), size, dimensions, format, color profile, dates, sidecar status (none / in sync / pending / conflict).
9. **All metadata** (expandable raw table, searchable).
Multi-selection: shows mixed-value indicators ("—") and applies edits to all selected.

### 4.11 Job center
Popover from status bar: per-job row (type, scope, progress bar, rate, ETA, pause/resume/cancel/retry), failed-items list with reason and "Retry failed". Settings link to throttling.

### 4.12 Settings
Sections: General · Library (roots, exclusions, watch on/off) · Metadata (write policy, sidecar naming, conflict behavior) · Faces (enable, thresholds presets, model, delete all face data) · AI Models (model manager) · AI Providers (LLM list, egress log) · Maps (packs, online geocoding opt-in) · Performance (workers, GPU, idle-only, cache size) · Privacy (offline mode, crash reports) · Shortcuts (rebindable) · Advanced (logs, DB maintenance, reindex).

### 4.13 First-run
1. Welcome — privacy statement in one paragraph.
2. Add folders (drag-in or picker; suggests OS Pictures folder).
3. Metadata write policy (default Sidecar, explain).
4. Faces: opt-in toggle with plain-language biometric note. If on, recognition starts immediately with the bundled Fast models (YuNet + SFace); a second choice offers the recommended High-accuracy model (AuraFace, ≈ 130–260 MB) via download or "Install from file…" for offline machines (AI_ARCHITECTURE §2.4).
5. Done → grid appears immediately, scanning in background.

## 5. Interaction patterns

| Pattern | Behavior |
|---|---|
| Selection model | Single-click selects; `Shift`-click range; `Cmd/Ctrl`-click toggle; marquee drag on empty space; `Cmd/Ctrl+A` all in current query (virtual — never materializes 100k IDs in renderer; selection stored as `{query, include[], exclude[]}`). |
| Bulk actions | Act on the selection descriptor; main process resolves IDs in SQL. Toast with Undo for catalog changes. |
| Drag & drop | Grid → sidebar targets (album, tag, person, folder*); target highlights; `*` folder drop = move files → requires confirmation. Grid → OS: file drag via `webContents.startDrag`. OS → window: folders = add root; files = reveal in catalog if indexed, else offer to add parent folder. |
| Undo | Catalog-only operations: unlimited undo stack per session (`Cmd/Ctrl+Z`, `Shift+Cmd+Z` / `Ctrl+Y`). File operations: undo via journal ("Undo rename of 240 files"). |
| Confirmation | Required for: move/rename/trash files, embedded metadata writes, sending data to cloud provider, deleting people/tags with > 0 photos, purging missing files. Dialog lists counts, sample names, and target. |
| Toasts | Bottom-center, 4 s, max 3 stacked, always with action when undoable. |
| Empty states | Plain text + one primary action ("Add a folder", "Enable face recognition"). |
| Offline/missing | Greyed tile + cloud-off icon; actions requiring the original are disabled with tooltip "Drive 'Photos-2TB' is not connected". |
| Context menus | Native menus (Electron `Menu.popup`) for tiles, sidebar items, faces. |
| Errors | Non-blocking banner in affected panel; details in job center; never raw stack traces in UI. |

## 6. Visual system

- **Framework**: Tailwind CSS v4 + shadcn/ui components (Base UI primitives, the shadcn default since 2026-07), customized to desktop density. Lucide icons at 16 px (toolbar 18 px).
- **Tokens**: CSS variables for neutral scale (12 steps), accent (follows OS accent via `systemPreferences.getAccentColor()` on macOS/Windows; fallback blue), semantic (success/warning/error), label colors (fixed: red #E5484D, yellow #F5D90A, green #46A758, blue #0090FF, purple #8E4EC6).
- **Themes**: dark (default for photo apps, neutral #1C1C1E-ish background so photos aren't color-shifted), light, system.
- **Typography**: system UI font stack (`-apple-system`, `Segoe UI Variable`, `Cantarell/Ubuntu/system-ui`); 13 px base; tabular numerals in metadata.
- **Motion**: ≤ 150 ms ease-out; disabled under `prefers-reduced-motion`.
- **Density**: 28 px list rows, 28 px sidebar rows (22 px tinted icon tiles, `--ck-tint-*`), 8 px grid gap.

## 7. Keyboard shortcuts (defaults; all rebindable)

`Mod` = Cmd on macOS, Ctrl on Windows/Linux.

| Scope | Key | Action |
|---|---|---|
| Global | `Mod+K` | Focus search |
| | `Mod+F` | Toggle filter bar |
| | `Mod+,` | Settings |
| | `Mod+O` | Add folder |
| | `Mod+1/2/3/4` | Grid / List / Timeline / Map |
| | `Mod+Alt+1` / `Mod+Alt+2` | Toggle left / right sidebar |
| | `Mod+[` / `Mod+]` | Back / Forward |
| | `Mod+Z` / `Mod+Shift+Z` | Undo / Redo |
| | `Mod+J` | Job center |
| | `Mod+Shift+P` | Command palette |
| | `?` | Shortcut cheat sheet |
| Grid/List | Arrows, `Home`/`End`, `PgUp`/`PgDn` | Move focus |
| | `Shift+Arrows` | Extend selection |
| | `Mod+A` / `Mod+D` | Select all / none |
| | `Enter` / `Space` | Open viewer / quick look |
| | `Mod+=` / `Mod+-` | Thumbnail size |
| | `Shift+J` | Toggle justified layout |
| | `Mod+Backspace` / `Delete` | Move to trash (confirm) |
| | `H` | Hide / unhide |
| | `Mod+R` | Reveal in Finder/Explorer |
| Rating (grid + viewer) | `0`–`5` | Set stars |
| | `6` `7` `8` `9` | Red / Yellow / Green / Blue label; `Shift+6` Purple |
| | `P` / `X` / `U` | Pick / Reject / Unflag |
| | `.` (grid) | Toggle favorite |
| | `Caps Lock` (setting) | Auto-advance after rating |
| Tagging | `T` | Focus tag input in inspector |
| | `Alt+1`–`Alt+9` | Apply tag from quick slot |
| | `Mod+Shift+T` | Tag manager |
| Viewer | `←`/`→` | Previous / next |
| | `Z` | Toggle fit / 100% |
| | `Mod+0` / `Mod+=` / `Mod+-` | Fit / zoom in / zoom out |
| | `F` | Toggle filmstrip |
| | `Tab` | Cycle info overlay |
| | `Shift+F` | Toggle face boxes |
| | `R` / `Shift+R` | Rotate view CW / CCW (non-destructive) |
| | `Mod+Shift+S` | Slideshow |
| | `Mod+Ctrl+F` / `F11` | Full screen |
| | `Esc` | Exit viewer |
| Video | `J` `K` `L` / `,` `.` | Shuttle / frame step |
| People review | `Y` / `N` / `S` / `Shift+Y` | Accept / reject / skip / accept all ≥ threshold |
| Map | `Shift+M` | Toggle map/grid split |

Conflict rule: single-letter shortcuts are disabled while a text input has focus.

## 8. Platform-native behaviors

| Concern | macOS | Windows | Linux |
|---|---|---|---|
| Menus | Full app menu bar (required) | In-window menu hidden behind `Alt`; command palette primary | Same as Windows |
| Title bar | `titleBarStyle: 'hiddenInset'` | `titleBarOverlay` with theme colors | Native frame default (WM compatibility); custom optional |
| Reveal file | "Reveal in Finder" | "Show in Explorer" | "Open containing folder" |
| Trash | `shell.trashItem` | Recycle Bin via `shell.trashItem` | freedesktop Trash via `shell.trashItem` |
| Accent | `systemPreferences.getAccentColor()` | same | fixed accent |
| Scrolling | Overlay scrollbars, rubber-band disabled in grid | Classic scrollbars | Follows GTK theme |
| Quick Look | `Space` = in-app quick look (not system) | same | same |

## 9. Accessibility

- All interactive elements focusable with visible focus ring; roving tabindex inside grid (`role="grid"`, `aria-rowcount` = total rows for virtualization).
- Thumbnails have `aria-label` = file name + date + rating + people.
- Color labels always paired with name text in inspector and tooltip (not color-only).
- Respect OS font scaling (rem-based sizing), high-contrast mode (Windows `forced-colors`).
- Screen-reader announcements (live region) for bulk operation results.

## 10. Usability acceptance tests

| Task | Target |
|---|---|
| New user adds a folder and opens a photo in viewer | < 30 s, no help |
| Rate 100 photos in viewer by keyboard | < 2 min, zero mouse use |
| Name an unknown face cluster and review 50 suggestions | < 90 s |
| Build the smart album from PRD §7 story 9 | < 60 s |
| Find "photos of Alice and Bob at the beach" (V1) | ≤ 2 query attempts |
