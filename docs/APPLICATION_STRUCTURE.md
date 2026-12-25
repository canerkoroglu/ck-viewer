# Application Structure — CK Viewer (as built)

Status: describes the code as of 2026-12-25 (after 0.3.0)
Related: [AI_FLOW](AI_FLOW.md) · [PERFORMANCE](PERFORMANCE.md) · design documents: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md), [DATABASE_DESIGN](DATABASE_DESIGN.md), [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md)

SYSTEM_ARCHITECTURE explains why the app is designed the way it is. This document describes what the code does today and where to find it. Where they differ, this one is right; §10 lists the differences.

Paths are relative to `apps/desktop/`.

---

## 1. The app in one page

CK Viewer is an offline-first desktop photo manager built on Electron. It catalogues photos **in place**: originals stay where they are, and everything the app knows lives in SQLite files next to them or in the user's profile.

The app's code runs in five operating-system processes, so that a slow query, a crashing decoder or a large model does not freeze the window.

```mermaid
flowchart TB
  R["<b>Renderer</b> (sandboxed)<br/>React · Zustand · TanStack Virtual"]
  M["<b>Main</b><br/>windows · ck:// · NetGateway · Keychain · supervisor"]
  C["<b>Core</b><br/>catalog · scheduler · scanner · queries"]
  ME["<b>Media</b><br/>sharp · ExifTool · hashing"]
  A["<b>AI</b><br/>ONNX Runtime · vector index"]
  CAT[("catalog.sqlite")]
  TH[("thumbs.sqlite")]
  VEC[("vectors.sqlite")]
  NET(("Internet"))

  R <-->|"RPC over MessagePort"| C
  R -->|"img src = ck://…"| M
  R -->|"privileged operations (ipc)"| M
  M -.->|"starts, restarts"| C & ME & A
  C <-->|MessagePort| ME
  C <-->|MessagePort| A
  C --> CAT
  C --> TH
  M -->|"read-only"| TH
  A --> VEC
  M -->|"offline switch, allowlist, log"| NET
```

| Process | Entry | Owns | Never does |
|---|---|---|---|
| Renderer | `src/renderer/src` | Layout, virtualized grid, viewer, input, optimistic UI state | File system, database, network |
| Main | `src/main/index.ts` | Windows, menus, dialogs, `ck://` and `app://`, all network access, secrets, starting the other processes | Decode images, run models, write the catalog |
| Core | `src/core/index.ts` | The only writer of `catalog.sqlite` and `thumbs.sqlite`; all domain logic; the job scheduler | Decode images, run models, open network connections |
| Media | `src/media/index.ts` | Decoding, thumbnails, metadata reading and writing, hashes | Write to a database (it returns results to Core) |
| AI | `src/ai/index.ts` | ONNX sessions, face vectors and image embeddings in `vectors.sqlite`, similarity search, clustering | Write the catalog, open network connections |

## 2. Source layout

```
apps/desktop/
  src/main/        windows, protocol, gateway, secrets, supervisor
  src/preload/     the small API the renderer sees as window.ck
  src/renderer/    React app: components/, features/<name>/, lib/, stores/
  src/core/        features/ (RPC handlers) + one folder per domain
  src/media/       decoders, metadata, shot measurements
  src/ai/          features/ (RPC handlers), faces/, clip/, florence/, simd.ts
  src/shared/      RPC, zod contract, rule AST, search syntax, i18n
  src/node/        helpers shared by the Node processes (log, crash, env)
  migrations/      catalog schema
  bench/  tests/   benchmarks, unit and end-to-end tests
```

**Core features** are listed once, in `src/core/modules.ts`. Each module exports `handlers` (its RPC methods) and an optional `init`.
**Renderer features** are listed in `src/renderer/src/features/index.ts`. Each one contributes sidebar sections, views, inspector panels, settings pages and commands (`features/types.ts`).

## 3. How the processes talk

### 3.1 RPC

`src/shared/rpc.ts` is a small request/response/event protocol that works over any message channel. `src/shared/contract/*` defines each method the renderer may call on Core, with a strict zod schema for its parameters. Core validates every call before the handler runs, so an unknown method or an unexpected key is rejected.

| Path | Transport | Validated |
|---|---|---|
| Renderer ↔ Core | MessagePort handed over by Main | zod contract |
| Renderer → Main | `ipcRenderer.invoke`, fixed allowlist (`main/native-ops.ts`) | zod, plus a sender check |
| Core ↔ Media, Core ↔ AI | MessagePort | trusted; typed by the handlers |
| Core → Main | parent port (`main.*`: path tokens, consent, network) | trusted |

The renderer never sends a file path as a permission. Dialogs and drops go through Main, which returns a short-lived, single-use token that Core redeems (`main/path-tokens.ts`).

### 3.2 Images: `ck://`

Images do not travel over RPC. The renderer uses URLs such as `ck://thumb/<photoId>/<tier>`, and Main answers them (`main/protocol.ts`).

- A stored thumbnail is read from `thumbs.sqlite` through a read-only handle in Main. Core is not involved.
- Anything else (originals, previews, face crops, full-resolution decodes, video) is resolved by Core. It accepts only ids of catalogued photos in folders that are online.
- `ck://map/…` serves map tiles through the network gateway and its cache.

### 3.3 Restarts

Main watches the three utility processes. When one exits unexpectedly, its pending calls fail, and it is restarted after 0.5 s, then 1 s, 2 s and so on up to 10 s (`main/backoff.ts`). Core is told that the port is gone and waits for the new one. Work is not lost, because the queue is a database table (§5).

## 4. Data

| Store | Writer | Content |
|---|---|---|
| `catalog.sqlite` | Core | Photos, files, folders, metadata, tags, people, faces, albums, events, stacks, AI results, the work queue, settings, logs of outgoing requests |
| `thumbs.sqlite` | Core | Thumbnails (160 and 320 px, plus the EXIF thumbnail as a placeholder), previews, face crops |
| `vectors.sqlite` | AI | Face vectors (encrypted by default), person prototypes, image embeddings, label embeddings |
| Profile folder | Main, Core | Downloaded models, tile cache, offline map areas, device settings, logs |

A catalog is a folder that can live anywhere, including an external drive. `main/catalog-lock.ts` makes sure that only one app instance has it open.

All stores use WAL mode. Core uses one connection for reading and writing. This works because queries are short: opening "All Photos" on a catalog of 100,000 photos takes about 20 ms ([PERFORMANCE](PERFORMANCE.md)).

**Undo.** Changes made by the user go through `core/mutate.ts` and `core/undo.ts`, which record how to revert them. Originals are never changed. Metadata is written to XMP sidecars when the user has chosen that policy.

## 5. The job scheduler

`src/core/scheduler.ts` runs all per-photo background work: thumbnails, metadata, faces, embeddings and so on.

### 5.1 The queue is a table

Each piece of work is a row `(task, photo_id)` in `processing_state` with a status, a version and an attempt count. Because of this:

- closing the app or a crash loses nothing;
- raising a task's `version` makes its photos run again;
- a photo that fails three times is left alone until the user chooses to retry.

### 5.2 Tasks

A feature registers a task with `registerTask`. A lower priority number runs first.

| Task | Resource | Priority | Batch | Waits for | Runs when |
|---|---|---|---|---|---|
| `thumb` | cpu | 5 | 3 | – | always |
| `mediainfo` | cpu | 7 | 3 | `thumb` | always |
| `exposure` | cpu | 8 | 16 | `thumb` | always |
| `metadata` | exif | 10 | 24 | – | always |
| `geocode` | io | 40 | 500 | `metadata` | the photo has a location without a place name |
| XMP sync | exif | 40 | 16 | – | sidecar policy |
| `faces` | ai | 40 | 4 | `thumb` | face recognition on, face models installed |
| `embed` | ai | 50 | 4 | `thumb` | semantic search on, model installed |
| `labels` | ai | 55 | 64 | `embed` | as `embed`, tag suggestions on |
| `faces_hq` | ai | 60 | 4 | `faces` | high accuracy on, model installed |
| shot signals | cpu | 65 | 4 | `thumb` | always |
| `chash` | io | 70 | 8 | – | always |
| `caption_local` | ai | 70 | 2 | `thumb` | local captions on, model installed |
| `ocr` | ai | 71 | 2 | `thumb`, `caption_local` | text recognition on, model installed |

Every resource has its own limit on batches running at once: `io` up to 2, `cpu` and `exif` as set by `perf.workers` (default 4), and `ai` 1. A long AI queue therefore cannot hold up thumbnails.

Tasks marked `background` stop while the computer is on battery (`perf.pauseOnBattery`, on by default) or in use (`perf.onlyWhenIdle`, off by default).

### 5.3 Choosing the next batch

```mermaid
flowchart LR
  E["enqueue / offer<br/>new, changed or unblocked photos"] --> K["known-ready ids<br/>(memory, per task)"]
  S["scan of the queue<br/>256 rows"] -->|"only when the ids run out"| K
  B["photos visible in the grid"] -->|"first"| P
  H["prefer(): images already decoded"] -->|"next"| P
  K --> P["pick a batch<br/>check that each row is still pending<br/>and its dependencies are done"]
  P --> RUN["run in Media or AI"]
  RUN --> D["store the results, mark the rows"]
  D -->|"release tasks that waited for this one"| K
```

The memory of known-ready ids is only a shortcut. The table stays the truth: every id is checked again when it is picked, and a slow round-robin scan (one task every 700 ms) finds rows that were changed some other way.

Rules to follow when you change this code:

1. If you mark a row as done outside a scheduler batch, call `settled(task, ids)`. Tasks that wait for it are then released at once instead of at the next safety scan.
2. Use `prefer` when some photos are cheaper to process right now. The AI tasks use it for photos whose decoded image is still in memory.
3. Report progress with `job.update()` as often as you like. Events are combined to at most one every 100 ms.

Library-wide passes that are not per-photo (imports, exports, duplicate scans) use `startJob` to appear in the same job list with pause and cancel.

## 6. From folder to grid

```mermaid
sequenceDiagram
  participant S as Scanner (Core)
  participant DB as catalog.sqlite
  participant Q as Scheduler (Core)
  participant M as Media
  participant R as Renderer
  S->>DB: register files and photos, with a quick hash
  S->>Q: photos.added → one row per enabled task
  R->>DB: query.open → ordered ids, query.window → tiles
  Note over R,Q: visible photos are boosted
  Q->>M: render (thumbnails, colour, hash, analysis image)
  M-->>Q: result
  Q->>DB: thumbnails to thumbs.sqlite, facts to the catalog
  Q-->>R: photos changed → tiles refresh → ck://thumb
```

- **Scanner** (`core/scanner.ts`, `core/scan/*`): walks the folder, skips files with an unchanged size and date, recognises moved files by size and hash, and pairs Live Photos. Watchers trigger a rescan of a folder when something changes.
- **Query engine** (`core/query.ts`): a query is turned into SQL once, and its ordered ids are kept in an `Int32Array` (about 400 KB per 100,000 photos, at most 12 open queries). The grid then asks for windows by position. Smart albums, search syntax and filters all compile to the same rule tree (`shared/query.ts`, `core/rules-sql.ts`); values are always bound parameters.
- **Tiles** (`renderer/src/lib/tile-cache.ts`): the renderer caches tile data by position. After a change, a tile that is still the same keeps its identity, so React does not render it again.

## 7. The renderer

- **State**: Zustand stores in `stores/`. `app.ts` holds the view, selection and preferences.
- **Grid**: `components/Grid.tsx` computes the layout (square, fit, justified, masonry) and renders only visible tiles. `PhotoTile` is memoized, and each tile subscribes only to its own data (`useTile(index)`).
- **Map**: MapLibre is large, so the map views are loaded on first use through `features/map/lazy.tsx`. Import `MapView`, `MiniMap` and `TrackMap` from there, never directly, or the library returns to the start-up bundle.
- **Texts**: all UI strings come from `shared/i18n`.

## 8. Security and privacy boundaries

| Boundary | How it is enforced |
|---|---|
| The renderer has no direct access to anything | Sandbox, context isolation, no Node, content security policy |
| One way to the internet | `main/net.ts` with the policy in `main/gateway.ts`: offline switch, HTTPS only, host allowlist, a log of every request |
| Keys | `main/secrets.ts` uses the operating system's key store. API keys are decrypted only in Main. The key for face vectors is given only to the AI process |
| Untrusted files | Decoded only in the Media process, which may crash without affecting the rest |
| Cloud AI | A native consent dialog in Main, see [AI_FLOW §7](AI_FLOW.md#7-optional-language-models) |

## 9. Windows and macOS

The app supports both. Rules for code that handles paths:

- `roots.current_path` holds the path as the system writes it (`C:\Photos`, `/Users/me/Photos`); `folders.rel_path` always uses `/`.
- Compare and split folders with `isInside`, `relInside` and `joinRel` (`src/node/volumes.ts`), never with `startsWith(folder + '/')`. On Windows they also ignore case.
- In the renderer, `baseName` (`lib/format.ts`) gives the file name of either kind of path.
- Put Back looks in `~/.Trash` and the volume's `.Trashes` on macOS, and in the drive's `$Recycle.Bin` on Windows, where the `$I…` record names the original path (`core/trash/logic.ts`).

What only macOS has today:

| Feature | On Windows |
|---|---|
| Decoding through ImageIO (`ck-imageio`) | HEIC/HEIF, BMP and ICO go through Windows' own codecs (`ck-wic`, below); PSD, JPEG 2000 and the like are reported as unsupported; RAW shows the camera's embedded preview; videos get a placeholder poster |
| Memory cards found automatically, Eject | Pick the card's folder yourself |
| Touch ID / password lock for hidden photos | Not available |
| Finding a library disk again by its identity (UUID) | Next to a movable catalog on the same disk, or Locate Folder |
| Install Update from File | Install the new package |
| Apple Photos import | Not offered |

**HEIC on Windows.** `src/media/wic.ts` runs `resources/bin/ck-wic.exe`, a small C# program (`native/wic/main.cs`) that decodes through the Windows Imaging Component. `scripts/build-wic.mjs` compiles it with the C# compiler that is part of Windows; `pnpm dev`, `build` and `dist:win` do that by themselves.

- CK ships no HEVC code (ADR-009). Windows needs **HEIF Image Extensions** and **HEVC Video Extensions** from the Microsoft Store. Without them the photo fails with a message that names both.
- The codec applies the file's rotation and mirroring; the EXIF orientation of a HEIC only repeats them and is not applied again. Display P3 is converted to sRGB.
- Photos that failed before are tried again at every start (`WIC_EXTS`, `core/scheduler.ts`), so an app update or a newly installed extension is enough.
- The helper ends after 30 s without work.

## 10. Where the code differs from the design

| SYSTEM_ARCHITECTURE says | The code does |
|---|---|
| Core has a pool of read connections in worker threads | One connection; queries are fast enough without it |
| Media writes `thumbs.sqlite` | Core writes it; Media only returns the encoded images |
| Media and AI use `worker_threads` pools | No worker threads. Media decodes in parallel on libuv threads (`UV_THREADPOOL_SIZE`, set in `main/supervisor.ts`); ONNX Runtime has its own threads |
| Heartbeat every 2 s | A process is restarted when it exits; there is no heartbeat |
| Media and AI start with the first job | Both start with the app |
| Progress every 250 ms, thermal throttling | Progress every 700 ms; battery and idle state only |
| 1280 px analysis images are kept in Media (up to 64) | Kept in Core (up to 24, `core/photos.ts`) |
| `packages/` and `tools/` in the repository | Everything is in `apps/desktop` |
