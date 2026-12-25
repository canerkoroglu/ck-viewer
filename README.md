# CK Viewer

A fast, private, offline-first photo manager for macOS (Apple Silicon). It catalogs your folders in place and adds local AI: face recognition, natural-language search, duplicate detection, and a 3D globe of where your photos were taken. Photos, thumbnails, metadata, and face data never leave the Mac unless you explicitly send something to a provider you configured.

- **Library**: add folders (local, external, network). Incremental scans, a live file watcher, move/rename detection by content fingerprint, offline volumes kept visible, missing-file handling.
- **Media**: full RAW decode from sensor data (Fujifilm RAF incl. X-Trans, Canon CR2/CR3, Nikon NEF/NRW, Sony, Olympus, Panasonic, Pentax, Leica, Hasselblad, DNG/ProRAW) and every macOS ImageIO format (HEIC/HEIF, AVIF, JPEG XL, PSD, JPEG 2000, EXR, TGA…) through a bundled Swift helper; Live Photos; video posters and on-demand H.264 copies for codecs the viewer can't play (ProRes, MPEG-2, DV…).
- **Browse**: virtualized grid (square / fit / justified / masonry) with instant first tiles (embedded EXIF thumbnails + ThumbHash placeholders), Quick Look on Space, preview pane and filmstrip modes, list, timeline, full-screen viewer with loupe and full-resolution zoom, slideshow, compare, RAW+JPEG and burst stacks, pick/reject culling mode, "For You" memories, and restore-where-you-left-off.
- **Navigate**: arrow keys through the folder tree, Alt+↑/↓ next/previous folder, ⌘G "Go to" bar for any folder, album, person, place, event, tag, year, saved search or pasted path.
- **Organize**: ratings, color labels, pick/reject, favorites, rotate (⌘R / ⌥⌘R; catalog-only, see below), hierarchical tags, albums, smart albums, structured search (`rating:>=4 person:"Anna" year:2025 -tag:work`), XMP sidecars that Lightroom, darktable, digiKam, and Bridge can read.
- **People**: on-device face detection and recognition (YuNet + SFace bundled; AuraFace for high accuracy), with two-stage indexing, review queue, and focus check for culling. Named faces are imported from Lightroom, digiKam, Picasa, and ACDSee XMP regions. Face vectors are encrypted at rest with a Keychain-held key.
- **Places & events**: an OpenStreetMap 3D globe with terrain and buildings, offline reverse geocoding (GeoNames: town, district, region and country, plus the landmark a photo was taken at, from ~200k notable sites, parks, mountains, lakes and beaches), places tree, and automatic events/trips ("Trip to Italy, May 2025").
- **Find**: semantic search with SigLIP 2 ("sunset over mountains"), Find Similar, and duplicates (exact content, same size, visually identical, near-duplicates) with bulk keep-best/merge/trash.
- **Migrate**: read-only importers for Lightroom `.lrcat` and digiKam databases (ratings, keywords, collections, faces).
- **Optional LLMs**: OpenAI, Anthropic, Gemini, Ollama, LM Studio for captions/tag suggestions, behind per-request consent and an egress log.

All bundled and downloadable components are open source and free for commercial use (see `docs/THIRD_PARTY_LICENSES.md`). No paid licenses, accounts, or API keys are required. The catalog is SQLite (WAL, single writer, integrity check at start, daily backups, XMP sidecars as a second copy of your edits); keep it on a local disk, not a network share.

## Import from a card, camera or folder

**File › Import ▸ From Card, Camera or Folder…** (⇧⌘I) copies photos and videos into a folder you choose; when a memory card or camera (a volume with a `DCIM` folder) is connected while CK Viewer runs, a notification offers the same. Files go into dated subfolders (an organize template, `{date:YYYY}/{date:YYYY-MM-DD}` by default), keep the camera's names or get new ones from a rename template (`{seq}` counts shots, so a RAW and its JPEG keep one number), and files the library or the destination already has (same name and size) are skipped. An optional second copy goes to a backup folder with the same subfolders. Each copy is written under a temporary name, checked by size and then renamed into place; nothing is ever overwritten and the card is only read. Afterwards the destination is scanned (or added as a library folder), and the card can be ejected.

## Rotate

Photo › Rotate (Edit menu ⌘R / ⌥⌘R, the context menu, or R / Shift+R in the viewer) is the only change CK makes to how a photo looks, and it never touches the original. The turn is a catalog field (`photos.rotation`, clockwise quarter turns on top of the file's own EXIF orientation); thumbnails, previews, full-resolution views, face boxes and exports follow it, and the XMP sidecar gets `tiff:Orientation` so Lightroom, darktable and Bridge show the same thing. A sidecar rotation made in another app is adopted while the photo has not been rotated in CK. Videos are not rotated (R turns only the viewer). Undo with ⌘Z.

## Finder

Folders, photos and videos open in CK Viewer from Finder's **Open With** menu. Settings › General › Finder › **Install** adds a Quick Action, **Open in CK Viewer**, to Finder's right-click menu (Quick Actions) and the Services menu. It is a small Automator workflow (`resources/finder`) copied to `~/Library/Services` that runs `open -b app.ckviewer.desktop` on the selected items. A catalogued folder or photo is shown in the library, and a new folder is offered for adding. The same button removes it, or you can switch it off in System Settings › General › Login Items & Extensions › Finder.

## Hidden photos lock

Settings › Privacy › **Lock hidden photos** puts the Hidden collection behind Touch ID (or the Mac's login password). How it works:

- **Who decides.** The lock is enforced by the Core process: while it is locked, the Hidden collection is refused and every other query (search, albums, smart albums, the map) leaves hidden photos out, whatever the renderer asks for. Only the main process can unlock or switch the lock on/off, and only after a system authentication, so a compromised UI can't bypass it; `settings.set` from the renderer is refused for this key.
- **Authentication.** Touch ID uses Electron's prompt (`systemPreferences.promptTouchID`). On a Mac without Touch ID, with the lid closed, or when you pick **Use password instead**, the bundled `ck-imageio` helper asks macOS for the owner authentication (`LAContext` `.deviceOwnerAuthentication`: login password, Touch ID or Apple Watch). CK never sees or stores a password.
- **How long it stays open.** The unlock lives only in Core's memory: it ends when you leave Hidden, when the screen locks or the Mac sleeps, and when the app quits. Turning the lock on or off also needs authentication.
- **What it is not.** It is a privacy screen inside CK, not encryption: hidden files stay where they are on disk and are visible in Finder. The setting is stored in the catalog, so it travels with it.

## Catalogs

A catalog is everything CK Viewer knows about your photos: library folders, ratings, tags, albums, people, face and search data, backups and caches. Your photo files are never moved into it. **File › New Catalog… / Open Catalog… / Open Recent Catalog ▸ / Show Catalog in Finder** and **Settings › Catalogs** manage them; switching restarts the app into the other catalog (a clean relaunch rather than restarting the background processes in place, so nothing from the previous catalog lingers), and the window title and status bar name the open one.

- **Default catalog**: the original location in the app's data folder (`catalog/`, `backups/`, the cache folder from Settings › Maintenance). Existing installs keep using it unchanged.
- **Other catalogs** are folders named `<Name>.ckcatalog` that you can put anywhere: `catalog.json` (manifest), `catalog.sqlite`, `vectors.sqlite`, `backups/` and, unless you opt out when creating it, `cache/` (thumbnails and previews). Models, logs, map tiles, keys and the list of recent catalogs (`catalogs.json`) stay in the app's data folder on each Mac.
- **Portable catalogs**: put the catalog on an external drive next to its photos. Library folders on the same drive are stored relative to the catalog and by the drive's volume UUID plus their path on it, so they are found again (and verified against a sample of their files) when the drive mounts under another name or on another Mac. Folders on other drives are matched by their own volume UUID; anything not found shows as offline until you locate it.
- **Safety**: a catalog can be open in only one copy of the app at a time (`catalog.lock` with pid, host and a heartbeat; a lock left by a crashed app or an unplugged drive is detected as stale, and a lock from another Mac can be overridden after a warning). Catalogs on network volumes are refused: keep them on a disk attached to the Mac (internal, USB or Thunderbolt). Every open runs the integrity check and migrations (backing up first), and a catalog written by a newer CK Viewer is refused with a message instead of being opened.
- **Face data on another Mac**: face vectors are encrypted with a key held in each Mac's Keychain, deliberately not stored with the catalog (that would defeat the encryption). On another Mac the people, names and face assignments carry over, but the vectors can't be opened there: Settings › Faces then offers **Re-index Faces**, which rebuilds them with that Mac's key while keeping every assignment. The key is per Mac, not per catalog.

## Run from source

Requirements: macOS 14+ on Apple Silicon, Node ≥ 22.18 (26 LTS recommended), pnpm 12, Xcode command-line tools (for `sips`/`qlmanage`, already part of macOS).

```sh
pnpm install
pnpm --filter @ck/desktop fetch:models     # YuNet + SFace face models (≈ 40 MB, SHA-256 verified)
pnpm --filter @ck/desktop build:geonames   # offline reverse-geocoding DB from GeoNames (CC BY 4.0; downloads ~440 MB once, incl. allCountries for landmarks)
pnpm --filter @ck/desktop fetch:basemap    # bundled offline world map from Natural Earth (≈ 5 MB, SHA-256 verified)
pnpm dev                                    # Electron + Vite dev mode
```

Larger models (AuraFace ≈ 260 MB, SigLIP 2 ≈ 410 MB) are downloaded on demand from Settings → AI Models. If a model the app needs is missing at launch, the app asks before downloading it. If the source cannot be reached, another address or a manual install can be used ([AI_FLOW](docs/AI_FLOW.md#when-a-source-cannot-be-reached)).

## Build the macOS app

```sh
pnpm dist:mac        # → apps/desktop/dist/CK Viewer-<version>-arm64.dmg (+ .zip)
```

`scripts/dist-mac.mjs` signs with the best identity in your login Keychain, always with the hardened runtime (`build/entitlements.mac.plist`):

| Identity found | Result |
|---|---|
| Developer ID Application (paid) | App signed, notarized and stapled; the DMG is signed, notarized and stapled too. Needs a `ck-notary` notarytool profile (or `APPLE_KEYCHAIN_PROFILE` / `APPLE_API_KEY*`); runs on any Mac |
| Apple Development (free Apple ID) | Signed; runs on this Mac, Gatekeeper rejects it elsewhere |
| none | Ad-hoc signed |

Without notarization, open the app the first time with right-click → **Open**, or run `xattr -dr com.apple.quarantine "/Applications/CK Viewer.app"`. The release build also regenerates `resources/licenses/THIRD_PARTY_NOTICES.txt` from the production dependency tree (`scripts/gen-notices.mjs`).

**Updating.** There is no update server and the app never checks for updates. To update an installed copy, use **CK Viewer › Install Update from File…** (or Settings › About) and pick the new `.dmg` or `.zip` from `pnpm dist:mac`. The app inside is verified first: `codesign --verify --deep --strict`, the same Team ID as the running app (ad-hoc builds refuse), the same bundle id, a newer version (equal offers Reinstall, older needs an explicit Downgrade) and Gatekeeper acceptance (`spctl`, i.e. notarized). After confirmation it is copied next to the installed bundle, the app quits and a small helper moves the old bundle to the Trash, puts the new one in its place and relaunches it; any failure keeps the installed app. The folder holding the app must be writable by your account (no admin prompt), and the item is disabled in development builds. Windows updates come from the Microsoft Store. The helper logs to `logs/update-helper.log` in the app's data folder.

## Build the Windows Microsoft Store package

On Windows (x64), or with the manual **Microsoft Store package** GitHub Actions workflow (`.github/workflows/msstore.yml`):

```sh
pnpm dist:win        # → apps/desktop/dist/CK Viewer <version>.appx (unsigned MSIX; the Store re-signs it)
```

`scripts/dist-win.mjs` needs the Store identity from Partner Center → Product management → Product identity in `MSSTORE_IDENTITY_NAME`, `MSSTORE_PUBLISHER` and `MSSTORE_PUBLISHER_DISPLAY_NAME` (repository variables of the same names for the workflow). It generates the Store tiles in `build/appx/` from `build/icon.png`. `pnpm dist:win --dir` builds `dist/win-unpacked` without them. Windows has no `ck-imageio` (macOS frameworks): media uses sharp/ExifTool, so RAW shows the embedded camera preview, HEVC-coded HEIC (iPhone photos) is unsupported (sharp's prebuilt libheif has no HEVC decoder), and videos get a placeholder poster.

## Test

```sh
pnpm --filter @ck/desktop check      # typecheck + oxlint + prettier --check + vitest (CI runs the same)
pnpm --filter @ck/desktop fixtures   # public-domain test library (NASA crew portraits) + media fixtures
pnpm --filter @ck/desktop test:e2e   # Playwright _electron against the built app (out/), isolated profile
pnpm --filter @ck/desktop bench      # synthetic 100k-photo catalog: queries + index use, job scheduler, AI math
```

## Architecture

```mermaid
flowchart LR
  R[Renderer<br/>React · sandboxed] -- MessagePort RPC --> C[Core<br/>catalog · scheduler · scanner]
  R -- ck:// --> M[Main<br/>protocol · dialogs · NetGateway · Keychain]
  C -- MessagePort --> ME[Media<br/>sharp · ExifTool · sips]
  C -- MessagePort --> A[AI<br/>ONNX Runtime · vectors]
  M -. spawns/supervises .-> C & ME & A
```

- `apps/desktop/src/main`: thin broker (windows, `ck://` protocol, privileged IPC allowlist, offline-switch NetGateway with map-tile cache, Keychain secrets, process supervisor).
- `apps/desktop/src/core`: single writer of `catalog.sqlite` and `thumbs.sqlite`, plus domain logic, zod-validated RPC, job scheduler, scanner/watcher, query engine, and feature modules.
- `apps/desktop/src/media`: stateless decoders (sharp/libvips, ExifTool, macOS ImageIO via `sips`, QuickLook posters).
- `apps/desktop/src/ai`: ONNX Runtime (CoreML → CPU), face pipeline, SigLIP 2, `vectors.sqlite`.
- `apps/desktop/src/shared`: RPC, zod contract, rule AST, search syntax, DTOs.
- `apps/desktop/src/renderer`: React 19 + Tailwind 4 + Zustand + TanStack Virtual; features register sidebar sections, views, inspector panels, and settings.

More detail, describing the code as it is:

- [Application structure](docs/APPLICATION_STRUCTURE.md): processes, data, job scheduler, renderer
- [AI flow](docs/AI_FLOW.md): faces, semantic search, captions, language models, and which model runs where
- [Performance](docs/PERFORMANCE.md): measurements, what was optimized, how to keep it fast

Planning and design documents live in [`docs/`](docs).
