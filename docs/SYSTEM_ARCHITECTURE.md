# System Architecture — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md)

> This is the design. For the application as it is built today, including the differences, see [APPLICATION_STRUCTURE](APPLICATION_STRUCTURE.md).

---

## 1. Architectural drivers

| Driver | Consequence |
|---|---|
| UI must never stall (100k–500k items, indexing running) | Renderer does only rendering; no DB, decode, or inference in renderer or on the Electron main thread's hot path. |
| Native code decoding untrusted files (libvips, libheif, LibRaw, ffmpeg, ONNX) can crash | Crash-isolated **utility processes**, restartable without losing app state. |
| SQLite single-writer semantics | One owner process for catalog writes; everyone else submits batches. |
| Offline-first + privacy | All network egress through one gateway with a hard offline switch and an audit log. |
| Desktop app, small team | A modular monolith in 3–4 OS processes; no services, no local HTTP servers, no microservices. |

## 2. Process topology

```mermaid
flowchart TB
  subgraph Renderer["Renderer (sandboxed, contextIsolation)"]
    UI[React UI<br/>Zustand stores · TanStack Virtual/Query]
    Pre[preload.ts<br/>contextBridge API]
  end
  subgraph Main["Main process (thin broker)"]
    Win[Windows · Menus · Dialogs · Tray]
    Proto[protocol.handle 'ck://'<br/>thumbs/previews/media]
    Sec[Secrets · safeStorage]
    Net[NetGateway<br/>offline switch · egress log]
    Sup[Process supervisor]
    Upd[Updater]
  end
  subgraph Core["Core utility process"]
    RPC[RPC router + zod validation]
    DB[(DB service<br/>catalog.sqlite writer)]
    Q[Query engine<br/>grid windows · smart albums · FTS]
    Sched[Job scheduler]
    Scan[Scanner + Watcher]
    Xmp[XMP sync]
    Geo[Reverse geocoder]
  end
  subgraph Media["Media utility process"]
    Sharp[sharp/libvips pool]
    Exif[ExifTool -stay_open pool]
    Raw[RAW/HEIC decoders]
    FF[ffmpeg/ffprobe spawn]
    Hash[xxh3/BLAKE3 hashing]
  end
  subgraph AI["AI utility process"]
    ORT[onnxruntime-node sessions<br/>CPU / CoreML / CUDA / DirectML]
    Face[Face pipeline]
    Clip[Image-text embeddings]
    VIdx[Vector index<br/>vectors.sqlite]
    Clus[Clusterer / matcher]
  end

  UI <--> Pre
  Pre <-- "MessagePort (RPC + events)" --> RPC
  Pre <-- "ipcRenderer.invoke (privileged ops)" --> Win
  UI -- "img src=ck://…" --> Proto
  Sup -.spawns/restarts.-> Core & Media & AI
  RPC --- DB & Q & Sched
  Sched <-- MessagePort --> Media
  Sched <-- MessagePort --> AI
  Proto -- "read-only" --> TDB[(thumbs.sqlite)]
  Proto -- "cache miss → priority render" --> Sched
  Core -- "provider/model/tile requests" --> Net
  AI -- "read-only" --> CatRO[(catalog RO)]
```

### 2.1 Responsibilities

| Process | Owns | Must not |
|---|---|---|
| **Renderer** | Layout, virtualized grid, viewer canvas, input, optimistic UI state, undo stack UI | Access Node, filesystem paths, DB, network (CSP `connect-src` limited to `ck:`) |
| **Main** | App lifecycle, `BrowserWindow`s, native menus/dialogs/context menus, `ck://` protocol, power/idle events, safeStorage encryption, NetGateway, auto-update, spawning & supervising utility processes, OS integrations (trash, reveal, drag-out) | Run SQL queries other than thumbs PK lookups; decode images; run inference |
| **Core** (utilityProcess) | Catalog DB (single writer + read connections), schema migrations, all domain logic (library, metadata, ratings, tags, people assignment rules, albums, search), job scheduler, scanner, watcher, XMP sync, reverse geocoding, FTS maintenance | Decode images or run ONNX (delegates) |
| **Media** (utilityProcess) | Thumbnails/previews, metadata extraction & writes (ExifTool), hashing, perceptual hashes, video posters, RAW/HEIC decode | Write to the catalog (returns results to Core) |
| **AI** (utilityProcess) | ONNX sessions, face detect/align/embed, image/text embeddings, vector store & KNN, clustering, local tagger/caption models; optional node-llama-cpp | Write to the catalog (returns results); network |

Why Core is a utility process rather than main: better-sqlite3 is synchronous; a 150 ms smart-album query on the main thread would delay protocol responses (thumbnails), window events, and IPC. Moving it out keeps main responsive with near-zero cost (one extra process, ~30–40 MB `[INFERENCE]`). Why separate Media and AI: crash isolation for native decoders, independent memory ceilings (AI may hold 0.5–2 GB of model/vector memory), and independent restart/priority.

Within Media and AI, CPU parallelism uses **`worker_threads` pools** (Piscina-style, or a minimal in-house pool) sized from `os.availableParallelism()` and user settings; sharp/libvips additionally uses its own threadpool (`sharp.concurrency()` tuned so total threads ≈ cores).

### 2.2 Supervision & recovery
- Main spawns Core first (blocks window data until migrations complete), then Media and AI lazily on first job.
- Heartbeats every 2 s; missed 3 → kill & respawn. Crash during a job item marks that item `failed` with `attempts++` (DATABASE_DESIGN §5.7) — a file that crashes the decoder 3 times is quarantined (skipped, listed in job center) so one bad file can't crash-loop indexing.
- Core crash: renderer shows a non-blocking "Reconnecting…" banner; main respawns Core, re-establishes MessagePorts; renderer re-subscribes and refetches visible windows.

## 3. IPC contract

### 3.1 Channels

| Path | Transport | Used for |
|---|---|---|
| Renderer ↔ Core | `MessageChannelMain` pair created by main; one port transferred to Core, the other to the renderer preload via `webContents.postMessage` | All domain RPC (queries, mutations), event streams (job progress, invalidations) |
| Renderer ↔ Main | `ipcRenderer.invoke` / `ipcMain.handle` on a fixed allowlist | Native dialogs, menus, window ops, reveal/trash/drag-out, secrets set/clear, consent prompts, app settings that main needs |
| Core ↔ Media / AI | MessagePorts (`utilityProcess` `postMessage` + transferred ports) | Work items and results; transferable `ArrayBuffer`s for pixel/embedding data |
| Renderer → images | `ck://` custom privileged scheme (`protocol.handle`) | Thumbnails, previews, face crops, full-res originals of browser-native formats, video with Range |

### 3.2 RPC envelope

```ts
// shared/ipc/envelope.ts  (illustrative type shapes, not implementation)
type Request  = { id: number; method: Method; params: unknown; signal?: number }; // signal = cancel token id
type Response = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: RpcError };
type Event    = { event: EventName; payload: unknown };
type RpcError = { code: 'VALIDATION'|'NOT_FOUND'|'CONFLICT'|'OFFLINE_ROOT'|'CANCELLED'|'INTERNAL'|'PERMISSION'; message: string; details?: unknown };
```

- Every `method` has a **zod schema for params and result** in `shared/ipc/contract.ts`; the router validates params on entry (reject unknown keys with `.strict()`), and tests validate results. Types for the renderer are inferred from the same schemas (`z.infer`), so the contract is single-sourced.
- Cancellation: renderer sends `{cancel: id}`; router aborts the handler's `AbortController`; long queries check `signal.aborted` between batches, and better-sqlite3 statements are kept short so cancellation latency is bounded.
- Versioning: contract has a `CONTRACT_VERSION`; preload refuses to connect on mismatch (protects against stale renderer after update).

### 3.3 Method groups (abridged; full list maintained in code)

| Group | Methods (examples) |
|---|---|
| `library.*` | `addRoot(pathToken)`, `removeRoot`, `relocateRoot`, `listRoots`, `folderChildren(folderId)`, `rescan(rootId)` |
| `query.*` | `open(querySpec) → {queryId, total}`, `window(queryId, start, count) → TileDTO[]`, `close(queryId)`, `facets(queryId)`, `positionOf(queryId, photoId)` |
| `photo.*` | `detail(photoId)`, `setRating(selection, n)`, `setLabel`, `setFlag`, `setFavorite`, `setHidden`, `setCaption`, `setLocation`, `revertMetadata(batchId)` |
| `selection.*` | Selection descriptor `{queryId, all?:true, include:number[], exclude:number[]}` resolves server-side |
| `tags.*` | `tree`, `create`, `rename`, `merge`, `move`, `delete`, `apply(selection, tagIds)`, `remove`, `acceptSuggestions`, `rejectSuggestions` |
| `people.*` | `list`, `clusters`, `nameCluster`, `merge`, `split(faceIds, target)`, `assign`, `reject(faceIds, personId)`, `reviewQueue(personId)`, `addManualFace`, `deleteAllFaceData` |
| `albums.*` / `collections.*` | CRUD, `addPhotos`, `reorder`, `validateRule`, `previewCount` |
| `search.*` | `parse(text)`, `suggest(prefix)`, `semantic(text, filters)`, `similar(photoId)` |
| `geo.*` | `clusters(bbox, zoom, filters)`, `placesTree`, `searchPlace(text)` |
| `jobs.*` | `list`, `pause`, `resume`, `cancel`, `retryFailed` |
| `ai.*` | `models.list/install/remove/activate`, `providers.list/upsert/test`, `run(task, selection, providerId)` (requires consent token for cloud) |
| `settings.*` | `get`, `set` (schema-validated) |
| Events | `jobs.progress`, `query.invalidated(queryIds)`, `photo.changed(ids)`, `roots.status`, `faces.reviewCount`, `core.status` |

### 3.4 Paths never cross into the renderer as capabilities
The renderer never sends absolute paths for file access. Adding a folder goes through `dialog.showOpenDialog` in main, which returns an opaque **path token** (random id → path map held in main for 60 s) passed to `library.addRoot`. Drag-in of folders: preload uses `webUtils.getPathForFile(file)` and immediately hands it to main for validation (must be a directory, must be user-initiated drop) which issues a token. Display paths (strings for UI) are fine; they grant nothing.

## 4. Data flows

### 4.1 Indexing pipeline

```mermaid
sequenceDiagram
  autonumber
  participant W as Watcher/Scanner (Core)
  participant DB as DB service (Core)
  participant S as Scheduler (Core)
  participant M as Media proc
  participant A as AI proc
  W->>W: walk dirs (fs.opendir, stat batch), skip unchanged dirs by mtime
  W->>DB: upsert files/photos (batch 500), mark seen_scan_id
  DB-->>S: enqueue processing_state(pending) for new/changed
  S->>M: metadata batch (ExifTool -stay_open, 50 files/req)
  M-->>S: metadata JSON
  S->>DB: write photo_metadata, metadata_raw, taken_local, GPS → photo_location, XMP-imported tags/ratings/faces
  S->>M: thumbnail(photo, tiers) — viewport items first
  M-->>S: webp blobs + dominant color + dHash + blur
  S->>DB: photos.dominant_rgb/phash/blur  (thumbs.sqlite written by Media)
  S->>A: faces(preview buffer 1280px) / embed(224–384px input)
  A-->>S: faces[bbox, landmarks, score, embedding id], image embedding stored in vectors.sqlite
  S->>DB: faces rows, assignments, cluster updates
  DB->>DB: fts_dirty drain → photos_fts
  DB-->>W: invalidate open queries (event)
```

Ordering and priorities:
1. **Discovery + registration** first for the whole root (fast: stat only) so the grid shows correct counts and file-name-sorted tiles immediately (placeholders).
2. **Metadata** next (dates needed for default sort; ExifTool batch is I/O + process bound).
3. **Thumbnails** with *viewport-driven priority*: the renderer reports visible ranges (`query.window`), Core boosts those photos to priority 0.
4. **Hashes, faces, embeddings** at background priority, throttled by power state (pause on battery < 20% or when user enables "only when idle"), and preemptible.

Shared decode: the Media process produces one oriented, sRGB, 1280-px **analysis image** per photo (kept briefly in memory / temp cache) that feeds thumbnails, phash, face detection, and embeddings — avoiding decoding a 45 MP RAW four times. AI receives it as a transferred `ArrayBuffer`.

### 4.2 Grid rendering

```mermaid
sequenceDiagram
  participant R as Renderer
  participant C as Core
  participant P as Main ck:// handler
  R->>C: query.open({source, filters, sort})
  C-->>R: {queryId, total: 104,233}
  R->>C: query.window(queryId, 0, 300)
  C-->>R: TileDTO[] (id, w, h, rating, label, flags, color)
  R->>P: <img src="ck://thumb/81233/320?v=3">
  P->>P: SELECT data FROM thumbnails WHERE photo_id=? AND tier=?
  alt hit
    P-->>R: 200 image/webp (immutable cache headers)
  else miss
    P->>C: requestThumb(81233, priority 0)
    C-->>P: ready
    P-->>R: 200 image/webp
  end
```

TileDTOs are ~60 bytes; a window of 300 is ~18 KB. Renderer keeps at most ~3 windows around the viewport (LRU), so memory is independent of library size.

### 4.3 Rating write path (optimistic, durable, interoperable)
1. Renderer updates Zustand optimistically and sends `photo.setRating(selection, 4)`.
2. Core: single transaction updates `photos.rating`, bumps `user_rev`, pushes undo record; emits `photo.changed`.
3. XMP sync task (debounced 2 s, batched) picks `ix_photos_xmp_dirty` rows → Media writes sidecars via ExifTool (merge semantics) → journal rows → `xmp_synced_rev = user_rev`.
4. If the root is read-only/offline, sync stays pending and resumes when writable.

### 4.4 External LLM request (cloud)
1. Renderer `ai.run('describe', selection, providerId)` → Core builds a **payload preview** (images resized to provider limit, metadata fields after redaction policy) → returns `consentRequired` with summary.
2. Main shows native consent sheet (not renderer-drawn, can't be spoofed by compromised renderer) → returns signed one-time consent token.
3. Core sends request via **Main NetGateway** with token; gateway checks offline switch, provider allowlist, writes `ai_egress_log`, then performs the HTTPS call (Electron `net.fetch`, system proxy/certs).
4. Results stored as `ai_descriptions` / `photo_tags(status='suggested', source='ai_cloud')`.

## 5. Concurrency & database access

- **Core** holds the single catalog writer and a small pool of read connections (worker_threads, 2–4) for heavy reads (smart albums, facets, exports) so long reads never block writes or each other (WAL allows concurrent readers).
- **Write batching**: a write queue coalesces small mutations (ratings during fast culling) into ≤ 50 ms transactions.
- **AI process** opens catalog read-only for job input lists only; it writes `vectors.sqlite` (its own DB).
- **Media process** writes `thumbs.sqlite` (its own DB); main reads it read-only (WAL readers don't block the writer).
- Checkpointing: PASSIVE checkpoint on idle; TRUNCATE on clean quit.

## 6. Job scheduler

| Concept | Design |
|---|---|
| Job | User-visible unit (`processing_jobs`), with scope and priority |
| Work item | `(task, photo_id)` from `processing_state` |
| Resource classes | `io` (scan, hashing), `exif` (ExifTool processes), `cpu` (sharp), `ai` (ONNX) — each with its own concurrency limit; prevents faces from starving thumbnails |
| Priorities | 0 interactive (visible tiles, viewer prefetch, user-requested), 10 foreground (just-added root metadata/thumbs), 100 background (faces, embeddings, dedupe), 200 maintenance |
| Preemption | Items are short (≤ 1 photo); scheduler picks highest priority next — no mid-item preemption needed |
| Backpressure | Bounded in-flight per resource class; DB write queue depth > threshold slows producers |
| Throttling | `powerMonitor` (main → Core): on battery, idle state, thermal state (macOS) → reduce `ai` and `cpu` concurrency or pause |
| Cancellation | `AbortSignal` per job; workers check between items; ExifTool batches are small |
| Retry | Per item, exponential backoff, 3 attempts, quarantine list |
| Resume | On startup, scheduler re-derives work from `processing_state` (pending/failed/stale version) — no fragile checkpoint files |
| Progress | Aggregated every 250 ms per job: done/total, rate (EWMA), ETA → `jobs.progress` event |

## 7. File indexing strategy

1. **Walk**: `fs.opendir` iterative BFS, `withFileTypes`, batched `lstat` (concurrency 32 on SSD, 4 on HDD/network — auto-detected by latency sampling). Symlinks not followed by default (cycle safety); junctions/aliases treated likewise.
2. **Unchanged-directory skip**: if a folder's mtime equals `folders.mtime_ms` **and** every child file's (size, mtime) matches on a sampled check, skip deep stat on rescans. (Directory mtime changes on add/remove/rename of direct children on APFS, NTFS, ext4; it does **not** change when a child file's content changes — so content edits are caught by the watcher while running, and by a full stat pass on scheduled rescans, default weekly.)
3. **Fingerprint**: `quick_hash` = xxh3-128(size ‖ first 64 KiB ‖ last 64 KiB) computed at registration (2 reads, ~0.2 ms on SSD); `content_hash` (BLAKE3) computed lazily for duplicate detection and move disambiguation.
4. **Move detection**: within a scan, collect `missing` and `new` sets; join on `(size, quick_hash)`; unique match ⇒ re-link (`files` UPDATE). Across sessions (moved while app closed), the same join runs at end of the startup reconciliation scan.
5. **Watcher**: platform-native recursive watching (FSEvents on macOS, ReadDirectoryChangesW on Windows, inotify on Linux) via the library chosen in ADR-012; events are debounced (1 s) and coalesced into "rescan folder X" tasks rather than trusted individually (events are lossy on all platforms). Network shares: no watching (unreliable); periodic rescan (default 1 h, configurable).
6. **Placeholders/cloud files**: skip files flagged as dataless/offline (iCloud, OneDrive, Dropbox online-only) so scanning never triggers mass downloads; show them as "cloud-only" with an option to include.
7. **Sidecars**: `.xmp` files are registered with `role='sidecar_xmp'`, linked to their photo; a changed sidecar (edited by Lightroom) triggers metadata re-import with conflict detection (`user_rev` vs sidecar's `MetadataDate`).

## 8. Caching architecture

| Layer | Content | Location | Size policy | Invalidation |
|---|---|---|---|---|
| L0 renderer | Decoded `<img>` bitmaps | Chromium memory cache | Chromium-managed; `decoding="async"`, `loading="lazy"` | URL version param `?v=` |
| L1 HTTP-ish | `ck://` responses | Chromium disk/memory cache disabled for `ck:` (we own caching) | — | — |
| L2 thumbs | 160 px + 320 px WebP | `thumbs.sqlite` | LRU cap (default 8 GB), 160 tier pinned | `fingerprint` ≠ file `quick_hash`, `version` bump |
| L3 previews | 2048 px JPEG for viewer (RAW/HEIC/huge files) | `cache/previews/` | LRU cap (default 5 GB) | as above |
| L4 analysis | 1280 px RGB buffer | Media memory, short-lived | ≤ 64 in flight | per job |
| Query cache | Ordered ID arrays per open query | Core memory | ≤ 8 open queries, ≤ 4 MB each | `query.invalidated` on writes affecting the predicate's fields |
| Metadata cache | TileDTO windows | Renderer (lib/tiles.ts) | ~3 windows | `photo.changed` events |
| Model cache | ONNX sessions | AI memory | Unload after 5 min idle | model switch |

Decoding policy for viewer: browser-native formats (JPEG, PNG, WebP, GIF, AVIF) at ≤ 30 MP are served original via `ck://original/<id>` and decoded by Chromium (GPU-accelerated, `createImageBitmap` for zoom tiles). Others (RAW, HEIC where Chromium can't decode, TIFF, > 30 MP) get a 2048 px preview immediately and an on-demand full-res render (tiled if > 50 MP) from Media.

## 9. Plugin / provider architecture

Not a general third-party plugin system at MVP (security + support cost). Instead, **internal extension points with stable interfaces**, which can later be exposed as a plugin SDK:

| Extension point | Interface (conceptual) | Implementations at V1 |
|---|---|---|
| `ImageDecoder` | `canDecode(ext, sniff) → score`; `decode(path, maxEdge, signal) → {rgba|jpeg, w, h, orientation}` | sharp, RAW-preview (ExifTool), LibRaw, HEIF (platform/libheif), video poster (ffmpeg) |
| `MetadataReader/Writer` | read → normalised record; write(fields, mode) → journal entries | ExifTool |
| `FaceDetector` / `FaceEmbedder` | ONNX model manifest + pre/post-processing spec | default commercial-safe models; BYO InsightFace (user-installed) |
| `ImageTextEmbedder` | `embedImages(batch)`, `embedText(strings)` | SigLIP-family / CLIP-family ONNX |
| `LlmProvider` | `capabilities`, `chat(messages, tools, signal)`, `vision`, `stream` | OpenAI, Anthropic, Gemini, OpenAI-compatible (Ollama, LM Studio, vLLM, llama.cpp server) |
| `MapTileSource` | style JSON + tile source (pmtiles file / cached remote) | bundled world low-zoom, downloadable regions, optional online |
| `Geocoder` | `reverse(lat, lon)`, `search(text)` | offline GeoNames; optional online (Nominatim-compatible, opt-in) |

Model packages are data, not code: a `manifest.json` declares inputs, outputs, normalisation, thresholds, license, and checksum (AI_ARCHITECTURE §7). No model package can ship executable JS.

## 10. Error handling

| Class | Handling |
|---|---|
| Validation (IPC) | `VALIDATION` error to caller; logged at debug; never crashes handler |
| Per-file processing failure | Item marked failed with reason; job continues; quarantine after 3 |
| Offline root / permission denied | `OFFLINE_ROOT` / `PERMISSION` errors; UI degrades per item; macOS TCC denial shows guidance |
| Disk full (cache/DB) | Pause background jobs; banner; catalog writes continue as long as possible (WAL) |
| DB corruption detected | Stop writes, offer restore from last `VACUUM INTO` backup, keep corrupt copy for export |
| Native crash in child | Supervisor restart + quarantine (see §2.2) |
| Network/provider errors | Typed (`AUTH`, `RATE_LIMIT`, `TIMEOUT`, `OFFLINE`), retry with backoff only for idempotent requests; never silently fall back from local to cloud |
| Renderer errors | React error boundaries per panel; panel shows "Something went wrong — Reload panel"; global boundary reloads the window preserving route |

## 11. Logging & diagnostics

- Structured JSON logs (`pino`-style, or a tiny in-house logger to avoid deps) per process → files in `logs/` with rotation; levels configurable; **no file paths or person names at info level by default** (hashed ids), full detail at debug with user opt-in.
- Crash dumps: Electron `crashReporter` with `uploadToServer: false` — minidumps stored locally; "Export diagnostics" bundles logs + dumps + anonymised system info into a zip the user can send manually.
- Performance marks (`performance.mark`) on startup phases and query timings, exported in diagnostics.

## 12. Settings

- **Catalog-scoped** settings (thresholds, write policy, exclusions) in `catalog.sqlite.settings` (move with the catalog).
- **Machine-scoped** settings (window bounds, GPU choice, cache paths, worker counts, offline switch) in `userData/config.json` (written atomically), owned by main and mirrored to Core.
- Both validated with zod schemas carrying defaults and versioned migrations.
- Secrets: API keys encrypted with the **async** `safeStorage` API (`encryptStringAsync`/`decryptStringAsync`; the sync API is deprecated in Electron 45 and removed in 46) — Keychain on macOS, DPAPI on Windows, libsecret/kwallet on Linux; if Linux falls back to the `basic_text` backend, the UI warns that keys are not protected by an OS keyring and offers to not persist them.

## 13. Security model

| Control | Setting |
|---|---|
| BrowserWindow | `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `allowRunningInsecureContent: false` |
| Navigation | `will-navigate` / `setWindowOpenHandler` deny everything except app origin; external links opened via `shell.openExternal` after allowlist (https only) |
| CSP | `default-src 'self'; img-src 'self' ck: blob: data:; media-src ck:; connect-src 'self' ck:; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'` (inline styles needed by Base UI/floating positioning — evaluate nonce approach); `object-src 'none'; base-uri 'none'; frame-ancestors 'none'` |
| Renderer network | `session.webRequest.onBeforeRequest` blocks all non-`ck:`/app-origin requests (map tiles are proxied through `ck://tiles/...` so the renderer never talks to the internet directly) |
| Permissions | `session.setPermissionRequestHandler` denies all (camera, mic, geolocation, notifications unless enabled) |
| Fuses | `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on, `EnableEmbeddedAsarIntegrityValidation` on, `GrantFileProtocolExtraPrivileges` off, `EnableCookieEncryption` on (ADR-020) |
| IPC | Allowlisted channels; zod `.strict()` validation; sender frame check (`event.senderFrame.url` is app origin) |
| `ck://` | IDs only; numeric validation; responses only for catalogued photos in online roots; no directory listing; Range support for media |
| Child processes | ExifTool/ffmpeg invoked with argument arrays (never shell strings), paths passed via `-@` argfile for ExifTool to avoid argument injection |
| Untrusted files | Decoders run in Media process; pixel limit (`sharp` `limitInputPixels`) and timeouts; memory cap via `--max-old-space-size` on utility processes |

## 14. Directory structure (planned monorepo)

```
ck-viewer/
  apps/desktop/
    src/main/          # main process: windows, protocol, net gateway, supervisor, updater
    src/preload/       # contextBridge API (no logic)
    src/renderer/      # React app (features/*, components/ui (shadcn), stores, routes)
    src/core/          # core utility process entry + domain modules
    src/media/         # media utility process entry + decoders
    src/ai/            # ai utility process entry + pipelines
    src/shared/        # zod IPC contract, DTOs, constants, pure utils (no Node/DOM imports)
    migrations/        # NNNN_init.sql baseline + later NNNN_*.sql; legacy/ = pre-baseline history
    resources/         # icons, geo/geonames.sqlite, map/world-lowzoom.pmtiles, licenses
  packages/
    rules/             # smart album AST + SQL compiler (pure, heavily unit-tested)
    xmp/               # XMP field mapping + merge logic (pure)
    face-cluster/      # clustering/matching algorithms (pure TS, typed arrays)
  tools/
    bench/  fixtures/  model-packager/  geonames-builder/
  docs/
```

Boundaries are enforced with ESLint `no-restricted-imports` (e.g. `renderer` cannot import `core`/`node:*`; `shared` imports nothing platform-specific).
